import { readFile } from 'node:fs/promises'
import type { SFTPWrapper } from 'ssh2'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getSharedManagedScriptPath } from '../../agent-hooks/installation/scripts/managed-hook-script-path'
import {
  hooksJsonErrorStatus,
  readHooksJsonWithRaw
} from '../../agent-hooks/installation/configuration/hooks-json-read'
import {
  withHooksJsonPathLock,
  writeHooksJsonAsync
} from '../../agent-hooks/installation/configuration/hooks-json-write-async'
import { writeManagedScript } from '../../agent-hooks/installation/scripts/managed-hook-script-write'
import type { HookDefinition } from '../../agent-hooks/installation/configuration/hook-config-schema'
import { ConcurrentFileEditError } from '../../filesystem/concurrent-file-edit-guard'
import {
  shouldRepairOrphanedWindowsHookCommand,
  wrapWindowsGuardedBatchHookCommand
} from '../../agent-hooks/installation/commands/windows-guarded-cmd-hook-command'
import { WINDOWS_ANTIGRAVITY_JSON_POST_SCRIPT } from './windows-hook-json-post'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from '../../agent-hooks/installation/commands/windows-native-hook-executable'
import { publishBundledWindowsNativeHookExecutable } from '../../agent-hooks/installation/scripts/windows-native-hook-publish'
import {
  restoreManagedScript,
  refreshManagedScriptIfPresent,
  scriptStillExists
} from '../../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  ANTIGRAVITY_EVENTS,
  ANTIGRAVITY_REPAIRED_EVENTS,
  getAntigravityNoOpStdout,
  type AntigravityEvent
} from './hook-events'
import {
  getAntigravityHookConfigPath,
  getAntigravityManagedCommand,
  getAntigravityManagedScriptPath,
  getAntigravityPosixManagedCommand,
  getAntigravityWindowsWrapperScriptPath
} from './hook-command'
import type { ManagedAgentHookScriptRefreshOptions } from '../../agent-hooks/installation/managed-agent-hook-registry'
import {
  getManagedScript,
  getWindowsWrapperScript,
  refreshAntigravityScriptsIfPresent
} from './hook-script'
import {
  buildInstalledConfig,
  bundleHasStaleManagedCommand,
  createAntigravityManagedCommandMatcher,
  getAntigravityDefaultTimeoutSeconds,
  getBundle,
  hasManagedCommand,
  indexRawAntigravityBundleFields,
  removeInstalledConfig
} from './hooks-json-bundle'
import { refreshAntigravityHookEntries } from './hook-entry-refresh'
import { installAntigravityHooksRemote } from './remote-hook-install'
import {
  getAntigravityTuiStateScript,
  getAntigravityTuiStateScriptPath,
  installLocalAntigravityTuiStateSettings,
  removeLocalAntigravityTuiStateSettings
} from './tui-state-settings'

const MAX_INSTALL_CAS_ATTEMPTS = 3

const PARSE_ERROR = 'Could not parse Antigravity hooks.json'

function concurrentEditStatus(
  configPath: string,
  error: ConcurrentFileEditError
): AgentHookInstallStatus {
  return { ...hooksJsonErrorStatus('antigravity', configPath, error.message), failureKind: 'race' }
}

export class AntigravityHookService {
  private getWindowsRuntimePath = (): Promise<string> => Promise.resolve(process.execPath)

  setWindowsRuntimePathProvider(provider: () => Promise<string>): void {
    this.getWindowsRuntimePath = provider
  }

  async refreshManagedScripts(options?: ManagedAgentHookScriptRefreshOptions): Promise<void> {
    if (process.platform === 'win32') {
      for (const event of ANTIGRAVITY_REPAIRED_EVENTS) {
        await refreshManagedScriptIfPresent(
          getAntigravityWindowsWrapperScriptPath(event),
          getWindowsWrapperScript(event.eventName)
        )
      }
    }
    const corePresent =
      process.platform !== 'win32' ||
      (await scriptStillExists(getAntigravityManagedScriptPath())) ||
      (await scriptStillExists(getAntigravityTuiStateScriptPath()))
    if (corePresent) {
      if (process.platform === 'win32') {
        await restoreManagedScript(
          getSharedManagedScriptPath('antigravity-hook-post.cjs'),
          WINDOWS_ANTIGRAVITY_JSON_POST_SCRIPT
        )
        // Installs from before #41298 lack the native reader the refreshed core prefers.
        await publishBundledWindowsNativeHookExecutable(
          getSharedManagedScriptPath(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME),
          { createMissing: true }
        )
      }
      await refreshAntigravityScriptsIfPresent(
        [
          [getAntigravityManagedScriptPath(), (p) => getManagedScript('local', p)],
          [getAntigravityTuiStateScriptPath(), (p) => getAntigravityTuiStateScript('local', p)]
        ],
        options?.resolveWindowsRuntimePath === false ? null : this.getWindowsRuntimePath
      )
    }
    const configPath = getAntigravityHookConfigPath()
    const raw = await readFile(configPath, 'utf8').catch(() => null)
    if (raw === null) {
      return
    }
    const availableEvents = new Set<AntigravityEvent>()
    if (corePresent) {
      for (const event of ANTIGRAVITY_REPAIRED_EVENTS) {
        if (
          process.platform !== 'win32' ||
          (await scriptStillExists(getAntigravityWindowsWrapperScriptPath(event)))
        ) {
          availableEvents.add(event)
        }
      }
    }
    const serialized = refreshAntigravityHookEntries(
      raw,
      (event, existingCommand) => {
        if (availableEvents.has(event)) {
          return getAntigravityManagedCommand(getAntigravityManagedScriptPath(), event)
        }
        // Upgrade orphaned unguarded or ReadToEnd-hanging Orca Windows entries in place even after
        // ~/.orca/agent-hooks removal, without touching user-owned paths.
        if (
          process.platform === 'win32' &&
          shouldRepairOrphanedWindowsHookCommand(existingCommand)
        ) {
          return wrapWindowsGuardedBatchHookCommand(getAntigravityWindowsWrapperScriptPath(event), {
            fallbackStdout: getAntigravityNoOpStdout(event.eventName),
            stdinMayStayOpen: true
          })
        }
        return undefined
      },
      getAntigravityDefaultTimeoutSeconds()
    )
    if (serialized !== raw) {
      await writeHooksJsonAsync(configPath, {}, { serialized, expectedRaw: raw })
    }
  }

  getStatus(): AgentHookInstallStatus {
    const configPath = getAntigravityHookConfigPath()
    const scriptPath = getAntigravityManagedScriptPath()
    const { config, raw, unparsable } = readHooksJsonWithRaw(configPath)
    if (!config) {
      return hooksJsonErrorStatus('antigravity', configPath, PARSE_ERROR, unparsable)
    }

    const bundle = getBundle(config)
    const isManagedCommand = createAntigravityManagedCommandMatcher()
    const currentCommands = new Set(
      ANTIGRAVITY_EVENTS.map((event) => getAntigravityManagedCommand(scriptPath, event))
    )
    const rawIndex = indexRawAntigravityBundleFields(raw)
    const staleManagedPresent = bundleHasStaleManagedCommand(
      bundle,
      isManagedCommand,
      currentCommands,
      raw
    )
    const missing: string[] = []
    let presentCount = 0
    for (const event of ANTIGRAVITY_EVENTS) {
      const definitions = Array.isArray(bundle[event.eventName])
        ? (bundle[event.eventName] as HookDefinition[])
        : []
      const cmd = getAntigravityManagedCommand(scriptPath, event)
      if (hasManagedCommand(definitions, cmd, rawIndex?.get(event.eventName))) {
        presentCount += 1
      } else {
        missing.push(event.eventName)
      }
    }

    const managedHooksPresent = presentCount > 0 || staleManagedPresent
    let state: AgentHookInstallState
    let detail: string | null
    if (missing.length === 0 && !staleManagedPresent) {
      state = 'installed'
      detail = null
    } else if (presentCount === 0 && !staleManagedPresent) {
      state = 'not_installed'
      detail = null
    } else {
      state = 'partial'
      detail =
        missing.length > 0
          ? `Managed hook missing for events: ${missing.join(', ')}`
          : 'Stale managed hook entries need cleanup'
    }
    return { agent: 'antigravity', state, configPath, managedHooksPresent, detail }
  }

  private writeLocalManagedScripts(scriptPath: string, runtimePath: string | undefined): void {
    if (process.platform === 'win32') {
      writeManagedScript(
        getSharedManagedScriptPath('antigravity-hook-post.cjs'),
        WINDOWS_ANTIGRAVITY_JSON_POST_SCRIPT
      )
      // Off the main thread's sync path; until it lands the core uses the Node reader.
      void publishBundledWindowsNativeHookExecutable(
        getSharedManagedScriptPath(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME),
        { createMissing: true }
      )
    }
    writeManagedScript(scriptPath, getManagedScript('local', runtimePath))
    if (process.platform === 'win32') {
      // Event wrappers avoid nested quoting in cmd.exe hook commands.
      for (const event of ANTIGRAVITY_EVENTS) {
        writeManagedScript(
          getAntigravityWindowsWrapperScriptPath(event),
          getWindowsWrapperScript(event.eventName)
        )
      }
    }
  }

  async install(options?: { shouldContinue?: () => boolean }): Promise<AgentHookInstallStatus> {
    const runtimePath =
      process.platform === 'win32' ? await this.getWindowsRuntimePath() : undefined
    // A disable that removed the hooks during the await must not be undone by this write.
    if (options?.shouldContinue && !options.shouldContinue()) {
      return this.getStatus()
    }
    const configPath = getAntigravityHookConfigPath()
    const scriptPath = getAntigravityManagedScriptPath()
    const isManagedCommand = createAntigravityManagedCommandMatcher()
    const defaultTimeout = getAntigravityDefaultTimeoutSeconds()
    let scriptsWritten = false

    for (let attempt = 0; attempt < MAX_INSTALL_CAS_ATTEMPTS; attempt++) {
      if (options?.shouldContinue && !options.shouldContinue()) {
        return this.getStatus()
      }
      const snapshot = readHooksJsonWithRaw(configPath)
      if (!snapshot.config) {
        return hooksJsonErrorStatus('antigravity', configPath, PARSE_ERROR, snapshot.unparsable)
      }
      if (!scriptsWritten) {
        this.writeLocalManagedScripts(scriptPath, runtimePath)
        scriptsWritten = true
      }
      buildInstalledConfig(
        snapshot.config,
        (event) => getAntigravityManagedCommand(scriptPath, event),
        isManagedCommand,
        defaultTimeout,
        snapshot.raw
      )
      try {
        await writeHooksJsonAsync(configPath, snapshot.config, {
          expectedRaw: snapshot.raw,
          shouldContinue: options?.shouldContinue
        })
        await installLocalAntigravityTuiStateSettings({
          runtimePath,
          shouldContinue: options?.shouldContinue
        })
        return this.getStatus()
      } catch (error) {
        if (!(error instanceof ConcurrentFileEditError)) {
          throw error
        }
        if (attempt + 1 >= MAX_INSTALL_CAS_ATTEMPTS) {
          return concurrentEditStatus(configPath, error)
        }
      }
    }
    return this.getStatus()
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    return await installAntigravityHooksRemote(sftp, remoteHome, getAntigravityPosixManagedCommand)
  }

  async remove(): Promise<AgentHookInstallStatus> {
    const configPath = getAntigravityHookConfigPath()
    const status = await withHooksJsonPathLock(configPath, async () => {
      for (let attempt = 0; attempt < MAX_INSTALL_CAS_ATTEMPTS; attempt++) {
        const snapshot = readHooksJsonWithRaw(configPath)
        if (!snapshot.config) {
          return hooksJsonErrorStatus('antigravity', configPath, PARSE_ERROR, snapshot.unparsable)
        }
        if (snapshot.raw === null || !removeInstalledConfig(snapshot.config, snapshot.raw)) {
          return this.getStatus()
        }
        try {
          await writeHooksJsonAsync(configPath, snapshot.config, { expectedRaw: snapshot.raw })
          return this.getStatus()
        } catch (error) {
          if (error instanceof ConcurrentFileEditError) {
            if (attempt + 1 < MAX_INSTALL_CAS_ATTEMPTS) {
              continue
            }
            return concurrentEditStatus(configPath, error)
          }
          throw error
        }
      }
      return this.getStatus()
    })
    await removeLocalAntigravityTuiStateSettings()
    return status
  }
}

export const antigravityHookService = new AntigravityHookService()
