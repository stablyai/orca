import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  resolveHooksJsonWritePathAsync,
  withHooksJsonPathLock,
  writeHooksJsonAsync
} from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { ConcurrentFileEditError } from '../filesystem/concurrent-file-edit-guard'
import { readObservedFileSync } from '../filesystem/file-content-observation'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { buildFreehandManagedScript } from './hook-script'
import {
  applyFreehandManagedHooks,
  buildFreehandHookStatus,
  inspectFreehandHooks,
  parseFreehandConfigObject,
  removeFreehandManagedHooks,
  type FreehandConfigObjectRead
} from './hook-config'
import {
  FREEHAND_HOOK_EVENTS,
  getFreehandManagedCommand,
  getFreehandManagedScriptFileName,
  getFreehandManagedScriptPath,
  getFreehandTargetConfigPaths,
  type FreehandHookTargetOptions
} from './hook-settings'
import {
  collectFreehandRemovalTargets,
  forgetManagedFreehandConfigPath,
  recordManagedFreehandConfigPath
} from './managed-homes'
import { installFreehandHooksRemote } from './remote-hook-install'

export { buildFreehandManagedScript } from './hook-script'

type GuardedConfigSnapshot =
  | { ok: true; writePath: string; config: Record<string, unknown>; raw: string | null | undefined }
  | { ok: false; status: AgentHookInstallStatus }

function readConfigObjectSync(configPath: string): FreehandConfigObjectRead {
  try {
    return parseFreehandConfigObject(readObservedFileSync(configPath, 'utf-8'))
  } catch (error) {
    const missing = isDefinitiveAbsence(error)
    return { config: missing ? {} : null, unparsable: false, raw: missing ? null : undefined }
  }
}

async function readOptionalRawFileAsync(filePath: string): Promise<string | null | undefined> {
  try {
    return await readFile(filePath, 'utf8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? null : undefined
  }
}

function errorStatus(
  configPath: string,
  detail: string,
  unparsable = false
): AgentHookInstallStatus {
  return {
    agent: 'freehand',
    state: 'error',
    configPath,
    managedHooksPresent: false,
    detail,
    ...(unparsable ? { failureKind: 'parse' } : {})
  }
}

async function readGuardedConfigAsync(configPath: string): Promise<GuardedConfigSnapshot> {
  let writePath: string
  try {
    writePath = await resolveHooksJsonWritePathAsync(configPath)
  } catch (error) {
    return {
      ok: false,
      status: errorStatus(configPath, error instanceof Error ? error.message : String(error))
    }
  }
  const raw = await readOptionalRawFileAsync(writePath)
  const parsed =
    raw === undefined ? { config: null, unparsable: false, raw } : parseFreehandConfigObject(raw)
  if (parsed.config === null) {
    return {
      ok: false,
      status: errorStatus(configPath, 'Could not parse Freehand config.json', parsed.unparsable)
    }
  }
  return { ok: true, writePath, config: parsed.config, raw: parsed.raw }
}

async function writeGuardedConfigAsync(
  configPath: string,
  writePath: string,
  expectedRaw: string | null | undefined,
  nextConfig: Record<string, unknown>,
  conflictDetail: string,
  shouldContinue?: () => boolean
): Promise<AgentHookInstallStatus | null> {
  try {
    await writeHooksJsonAsync(configPath, nextConfig, {
      expectedRaw,
      expectedWritePath: writePath,
      shouldContinue
    })
    return null
  } catch (error) {
    if (error instanceof ConcurrentFileEditError) {
      return errorStatus(configPath, conflictDetail)
    }
    throw error
  }
}

export class FreehandHookService {
  private getStatusForConfigPath(configPath: string): AgentHookInstallStatus {
    const scriptPath = getFreehandManagedScriptPath()
    const { config, unparsable } = readConfigObjectSync(configPath)
    if (config === null) {
      return errorStatus(configPath, 'Could not parse Freehand config.json', unparsable)
    }
    const isManaged = createManagedCommandMatcher(getFreehandManagedScriptFileName())
    const inspection = inspectFreehandHooks(
      config,
      FREEHAND_HOOK_EVENTS,
      getFreehandManagedCommand(scriptPath),
      isManaged
    )
    return buildFreehandHookStatus(
      configPath,
      inspection,
      FREEHAND_HOOK_EVENTS.length,
      existsSync(scriptPath)
    )
  }

  private async runForTargets(
    targets: { primary: string; all: string[] },
    action: (configPath: string) => Promise<AgentHookInstallStatus>
  ): Promise<AgentHookInstallStatus> {
    let firstError: AgentHookInstallStatus | null = null
    for (const configPath of targets.all) {
      const result = await action(configPath)
      if (result.state === 'error' && firstError === null) {
        firstError = result
      }
    }
    return firstError ?? this.getStatusForConfigPath(targets.primary)
  }

  getStatus(options?: FreehandHookTargetOptions): AgentHookInstallStatus {
    return this.getStatusForConfigPath(getFreehandTargetConfigPaths(options).primary)
  }

  async install(
    options?: { shouldContinue?: () => boolean } & FreehandHookTargetOptions
  ): Promise<AgentHookInstallStatus> {
    const scriptPath = getFreehandManagedScriptPath()
    const conflictDetail = 'Freehand config.json changed during install. Retry the install.'
    return await this.runForTargets(getFreehandTargetConfigPaths(options), (configPath) =>
      withHooksJsonPathLock(configPath, async () => {
        if (options?.shouldContinue && !options.shouldContinue()) {
          return this.getStatusForConfigPath(configPath)
        }
        const snapshot = await readGuardedConfigAsync(configPath)
        if (!snapshot.ok) {
          return snapshot.status
        }
        if (options?.shouldContinue && !options.shouldContinue()) {
          return this.getStatusForConfigPath(configPath)
        }
        // Write the script before config.json so interrupted installs cannot point at a missing file.
        writeManagedScript(scriptPath, buildFreehandManagedScript())
        const isManaged = createManagedCommandMatcher(getFreehandManagedScriptFileName())
        const edited = applyFreehandManagedHooks(
          snapshot.config,
          FREEHAND_HOOK_EVENTS,
          getFreehandManagedCommand(scriptPath),
          isManaged
        )
        if (edited.changed) {
          const conflict = await writeGuardedConfigAsync(
            configPath,
            snapshot.writePath,
            snapshot.raw,
            edited.config,
            conflictDetail,
            options?.shouldContinue
          )
          if (conflict) {
            return conflict
          }
        } else {
          const currentPath = await resolveHooksJsonWritePathAsync(configPath).catch(() => null)
          const currentRaw =
            currentPath === snapshot.writePath
              ? await readOptionalRawFileAsync(snapshot.writePath)
              : undefined
          if (currentRaw !== snapshot.raw) {
            return errorStatus(configPath, conflictDetail)
          }
        }
        const status = this.getStatusForConfigPath(configPath)
        if (status.managedHooksPresent && !options?.freehandHome?.trim()) {
          await recordManagedFreehandConfigPath(configPath)
        }
        return status
      })
    )
  }

  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(
      getFreehandManagedScriptPath(),
      buildFreehandManagedScript()
    )
  }

  installRemote(
    sftp: SFTPWrapper,
    remoteHome: string,
    freehandHomeDir?: string
  ): Promise<AgentHookInstallStatus> {
    return installFreehandHooksRemote(sftp, remoteHome, freehandHomeDir)
  }

  async remove(options?: FreehandHookTargetOptions): Promise<AgentHookInstallStatus> {
    return await this.runForTargets(await collectFreehandRemovalTargets(options), (configPath) =>
      withHooksJsonPathLock(configPath, async () => {
        const snapshot = await readGuardedConfigAsync(configPath)
        if (!snapshot.ok) {
          return snapshot.status
        }
        const isManaged = createManagedCommandMatcher(getFreehandManagedScriptFileName())
        const removed = removeFreehandManagedHooks(snapshot.config, isManaged)
        if (removed.changed) {
          const conflict = await writeGuardedConfigAsync(
            configPath,
            snapshot.writePath,
            snapshot.raw,
            removed.config,
            'Freehand config.json changed during removal. Retry the removal.'
          )
          if (conflict) {
            return conflict
          }
        }
        const status = this.getStatusForConfigPath(configPath)
        if (status.state !== 'error') {
          await forgetManagedFreehandConfigPath(configPath)
        }
        return status
      })
    )
  }
}

export const freehandHookService = new FreehandHookService()
