import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { createManagedCommandMatcher } from '../agent-hooks/installation/commands/managed-hook-command-matching'
import {
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installation/remote/hook-text-files-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import { applyFreehandManagedHooks, parseFreehandConfigObject } from './hook-config'
import { buildFreehandManagedScript } from './hook-script'
import {
  FREEHAND_HOOK_EVENTS,
  getFreehandPosixManagedScriptFileName,
  getFreehandRemoteConfigPath,
  getFreehandRemoteManagedCommand
} from './hook-settings'

function remoteErrorStatus(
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

export async function installFreehandHooksRemote(
  sftp: SFTPWrapper,
  remoteHome: string,
  freehandHomeDir?: string
): Promise<AgentHookInstallStatus> {
  const remoteConfigPath = getFreehandRemoteConfigPath(remoteHome, freehandHomeDir)
  const remoteScriptFileName = getFreehandPosixManagedScriptFileName()
  const remoteScriptPath = `${remoteHome.replace(/\/+$/, '')}/.orca/agent-hooks/${remoteScriptFileName}`
  const conflictDetail = 'Remote Freehand config.json changed during install. Retry the install.'
  try {
    const body = await readTextFileRemote(sftp, remoteConfigPath)
    const { config, unparsable } = parseFreehandConfigObject(body)
    if (config === null) {
      return remoteErrorStatus(
        remoteConfigPath,
        'Could not parse remote Freehand config.json',
        unparsable
      )
    }
    await writeManagedScriptRemote(sftp, remoteScriptPath, buildFreehandManagedScript('posix'))
    const edited = applyFreehandManagedHooks(
      config,
      FREEHAND_HOOK_EVENTS,
      getFreehandRemoteManagedCommand(remoteScriptPath),
      createManagedCommandMatcher(remoteScriptFileName)
    )
    if (edited.changed) {
      const written = await writeTextFileRemoteAtomic(
        sftp,
        remoteConfigPath,
        `${JSON.stringify(edited.config, null, 2)}\n`,
        { computedFrom: body }
      )
      if (!written) {
        return remoteErrorStatus(remoteConfigPath, conflictDetail)
      }
    } else if ((await readTextFileRemote(sftp, remoteConfigPath)) !== body) {
      return remoteErrorStatus(remoteConfigPath, conflictDetail)
    }
    return {
      agent: 'freehand',
      state: 'installed',
      configPath: remoteConfigPath,
      managedHooksPresent: true,
      detail: null
    }
  } catch (error) {
    return remoteErrorStatus(
      remoteConfigPath,
      error instanceof Error ? error.message : String(error)
    )
  }
}
