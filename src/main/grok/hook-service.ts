import { lstatSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { resolveGrokHomeDir } from '../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import {
  hooksJsonErrorStatus,
  readHooksJsonWithRaw
} from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { isOrcaOwnedRemnant, removeManagedGrokHookEntries } from './grok-hook-config-cleanup'
import { removeGrokHookBackupEntriesAsync } from './grok-hook-backup-cleanup'
import { buildInstalledGrokConfig, GROK_EVENTS } from './grok-hook-config'
import { installRemoteGrokHook } from './grok-hook-remote-install'
import {
  getGrokManagedCommand,
  getGrokManagedScript,
  getGrokManagedScriptFileName,
  getGrokManagedScriptPath
} from './grok-hook-script'
import {
  isGrokHookConfigSymlink,
  readGrokHookConfigSnapshot,
  removeGrokHookConfigIfUnchanged,
  writeGrokHookConfigIfUnchanged
} from './grok-hook-config-file'
import {
  hasRegisteredGrokHookOwner,
  registerGrokHookOwner,
  releaseGrokHookOwnerAndCheckForPeers,
  unregisterGrokHookOwner
} from './grok-hook-owners'
import {
  clearGrokConfigMarker,
  matchesGrokConfigMarker,
  recordGrokConfigMarker
} from './grok-hook-symlink-cleanup-marker'
import {
  forgetWindowsGrokLaunch,
  pauseWindowsGrokRegistration,
  rememberWindowsGrokLaunch,
  resumeWindowsGrokRegistration,
  withWindowsGrokRegistration
} from './windows-grok-hook-registration'

function getConfigPath(): string {
  // Use Grok's selected home and a dedicated managed file so unrelated user hook files stay untouched.
  return join(resolveGrokHomeDir(), 'hooks', 'orca-status.json')
}

function isSymbolicLinkSync(configPath: string): boolean {
  try {
    return lstatSync(configPath).isSymbolicLink()
  } catch {
    return false
  }
}

function readGrokHookConfigRawSync(configPath: string): string | null {
  try {
    return readFileSync(configPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null
    }
    throw error
  }
}

function notInstalledStatus(
  configPath: string,
  detail: string | null = null
): AgentHookInstallStatus {
  return {
    agent: 'grok',
    state: detail ? 'error' : 'not_installed',
    configPath,
    managedHooksPresent: false,
    detail
  }
}

const PARSE_ERROR_DETAIL = 'Could not parse Grok hook config'

type InstallOptions = { userInitiated?: boolean; shouldContinue?: () => boolean }

export class GrokHookService {
  private windowsLaunch?: Promise<void>

  async refreshManagedScripts(resumeWindowsGrok?: () => boolean): Promise<void> {
    const present = await refreshManagedScriptIfPresent(
      getGrokManagedScriptPath(),
      getGrokManagedScript()
    )
    if (present && resumeWindowsGrok?.()) {
      await withWindowsGrokRegistration(() =>
        resumeWindowsGrokRegistration(getConfigPath(), resumeWindowsGrok)
      )
    }
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getConfigPath()
    const scriptPath = getGrokManagedScriptPath()
    const { config, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('grok', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    const command = getGrokManagedCommand(scriptPath)
    const missing: string[] = []
    let presentCount = 0
    for (const event of GROK_EVENTS) {
      const definitions = Array.isArray(config.hooks?.[event.eventName])
        ? config.hooks![event.eventName]!
        : []
      const hasCommand = definitions.some((definition) =>
        (definition.hooks ?? []).some((hook) => hook.command === command)
      )
      if (hasCommand) {
        presentCount += 1
      } else {
        missing.push(event.eventName)
      }
    }

    const managedHooksPresent = presentCount > 0
    let state: AgentHookInstallState
    let detail: string | null
    if (missing.length === 0) {
      state = 'installed'
      detail = null
    } else if (presentCount === 0) {
      state = 'not_installed'
      detail = null
    } else {
      state = 'partial'
      detail = `Managed hook missing for events: ${missing.join(', ')}`
    }
    return { agent: 'grok', state, configPath, managedHooksPresent, detail }
  }

  /** A later edit of an empty file is a new opt-out, even after a restart. */
  async rememberExplicitEnable(): Promise<void> {
    const path = getConfigPath()
    const { raw, config } = await readGrokHookConfigSnapshot(path)
    if (raw !== null && config && Object.keys(config.hooks ?? {}).length === 0) {
      await recordGrokConfigMarker(path, raw, 'explicit_enable')
    }
  }

  async install(options?: InstallOptions): Promise<AgentHookInstallStatus> {
    const launch = withWindowsGrokRegistration(() => this.installLocal(options))
    if (process.platform === 'win32') {
      this.windowsLaunch = launch.then(
        () => {},
        () => {}
      )
    }
    return launch
  }

  private async installLocal(options?: InstallOptions): Promise<AgentHookInstallStatus> {
    const configPath = getConfigPath()
    const scriptPath = getGrokManagedScriptPath()
    const snapshot = readHooksJsonWithRaw(configPath)
    const { config, unparsable } = snapshot
    if (!config) {
      return hooksJsonErrorStatus('grok', configPath, PARSE_ERROR_DETAIL, unparsable)
    }

    // Empty configs mean user opt-out unless explicitly re-enabled or matched to Orca's own symlink-cleanup marker.
    const configIsSymlink = await isGrokHookConfigSymlink(configPath)
    let explicit = false
    if (snapshot.raw !== null && Object.keys(config.hooks ?? {}).length === 0) {
      explicit = await matchesGrokConfigMarker(configPath, snapshot.raw, 'explicit_enable')
      const cleaned =
        configIsSymlink &&
        !explicit &&
        (await matchesGrokConfigMarker(configPath, snapshot.raw, 'symlink'))
      if (!options?.userInitiated && !explicit && !cleaned) {
        return this.getStatus()
      }
    }

    if (options?.shouldContinue?.() === false) {
      return this.getStatus()
    }
    if (readGrokHookConfigRawSync(configPath) !== snapshot.raw) {
      return notInstalledStatus(configPath, 'Grok hook config changed during installation')
    }
    buildInstalledGrokConfig(
      config,
      getGrokManagedCommand(scriptPath),
      getGrokManagedScriptFileName()
    )
    const ownsWindowsHook = process.platform === 'win32'
    try {
      if (ownsWindowsHook) {
        await registerGrokHookOwner()
        if (options?.shouldContinue?.() === false) {
          await unregisterGrokHookOwner()
          return notInstalledStatus(configPath)
        }
      }
      writeManagedScript(scriptPath, getGrokManagedScript())
      if (!writeHooksJson(configPath, config, { computedFrom: snapshot.raw })) {
        if (ownsWindowsHook) {
          await unregisterGrokHookOwner()
        }
        return notInstalledStatus(configPath, 'Grok hook config changed during installation')
      }
      if (ownsWindowsHook) {
        await rememberWindowsGrokLaunch(configPath).catch((error: unknown) => {
          console.warn('[grok] could not remember the Windows registration:', error)
        })
      }
      if (configIsSymlink) {
        await clearGrokConfigMarker(configPath, 'symlink')
      }
      if (explicit) {
        await clearGrokConfigMarker(configPath, 'explicit_enable')
      }
      return this.getStatus()
    } catch (error) {
      if (ownsWindowsHook) {
        await unregisterGrokHookOwner()
      }
      throw error
    }
  }

  async installRemote(
    sftp: SFTPWrapper,
    remoteHome: string,
    remoteGrokHome?: string
  ): Promise<AgentHookInstallStatus> {
    return await installRemoteGrokHook(
      sftp,
      remoteHome,
      remoteGrokHome,
      getGrokManagedScript('posix')
    )
  }

  async remove(): Promise<AgentHookInstallStatus> {
    return withWindowsGrokRegistration(() => this.removeLocal())
  }

  private async removeLocal(): Promise<AgentHookInstallStatus> {
    const configPath = getConfigPath()
    if (process.platform === 'win32') {
      await unregisterGrokHookOwner()
      await forgetWindowsGrokLaunch().catch((error: unknown) => {
        console.warn('[grok] could not forget the Windows registration:', error)
      })
    }
    const snapshot = readHooksJsonWithRaw(configPath)
    const config = snapshot.config
    if (!config) {
      return hooksJsonErrorStatus('grok', configPath, PARSE_ERROR_DETAIL, snapshot.unparsable)
    }
    if (snapshot.raw === null) {
      return notInstalledStatus(configPath)
    }
    const cleanup = removeManagedGrokHookEntries(config, getGrokManagedScriptFileName())
    if (!cleanup.removedAny) {
      return notInstalledStatus(configPath)
    }
    if (readGrokHookConfigRawSync(configPath) !== snapshot.raw) {
      return notInstalledStatus(configPath, 'Grok hook config changed during cleanup')
    }
    // Preserve user-owned symlinks: strip entries through their target instead of unlinking the link.
    const symlink = isSymbolicLinkSync(configPath)
    if (isOrcaOwnedRemnant(cleanup.config) && !symlink) {
      rmSync(configPath, { force: true })
    } else if (!writeHooksJson(configPath, cleanup.config, { computedFrom: snapshot.raw })) {
      return notInstalledStatus(configPath, 'Grok hook config changed during cleanup')
    } else if (symlink) {
      await recordGrokConfigMarker(
        configPath,
        `${JSON.stringify(cleanup.config, null, 2)}\n`,
        'symlink'
      )
    }
    await removeGrokHookBackupEntriesAsync(configPath)
    return notInstalledStatus(configPath)
  }

  async removeAsync(): Promise<AgentHookInstallStatus> {
    // The first launch creates the registration before other processes can lock it.
    await this.windowsLaunch
    return withWindowsGrokRegistration(() => this.removeOnQuit())
  }

  private async removeOnQuit(): Promise<AgentHookInstallStatus> {
    const configPath = getConfigPath()
    const ownsWindowsHook = process.platform === 'win32'
    let peerOwnsWindowsHook = false
    const releaseOwner = async (): Promise<boolean> => {
      peerOwnsWindowsHook = await releaseGrokHookOwnerAndCheckForPeers()
      return !peerOwnsWindowsHook
    }
    const mutationOptions = ownsWindowsHook
      ? {
          beforeHold: releaseOwner,
          shouldCommit: async () => !(await hasRegisteredGrokHookOwner())
        }
      : undefined
    const snapshot = await readGrokHookConfigSnapshot(configPath)
    if (!snapshot.config) {
      if (ownsWindowsHook) {
        await releaseOwner()
      }
      return hooksJsonErrorStatus('grok', configPath, PARSE_ERROR_DETAIL, snapshot.unparsable)
    }
    if (snapshot.raw === null) {
      if (ownsWindowsHook) {
        await releaseOwner()
      }
      return notInstalledStatus(configPath)
    }
    const cleanup = removeManagedGrokHookEntries(snapshot.config, getGrokManagedScriptFileName())
    if (!cleanup.removedAny) {
      if (ownsWindowsHook) {
        await releaseOwner()
      }
      return notInstalledStatus(configPath)
    }
    const configIsSymlink = await isGrokHookConfigSymlink(configPath)
    const unlinkable = isOrcaOwnedRemnant(cleanup.config) && !configIsSymlink
    const serialized = `${JSON.stringify(cleanup.config, null, 2)}\n`
    const updated = unlinkable
      ? await removeGrokHookConfigIfUnchanged(configPath, snapshot.raw, mutationOptions)
      : await writeGrokHookConfigIfUnchanged(configPath, snapshot.raw, serialized, mutationOptions)
    if (peerOwnsWindowsHook) {
      return this.getStatus()
    }
    if (updated && configIsSymlink) {
      await recordGrokConfigMarker(configPath, serialized, 'symlink')
    }
    if (updated) {
      await removeGrokHookBackupEntriesAsync(configPath)
      if (ownsWindowsHook) {
        await pauseWindowsGrokRegistration(
          configPath,
          snapshot.config,
          unlinkable ? null : serialized
        )
      }
    }
    return updated
      ? notInstalledStatus(configPath)
      : notInstalledStatus(configPath, 'Grok hook config changed during cleanup')
  }
}

export const grokHookService = new GrokHookService()
