import type { SFTPWrapper } from 'ssh2'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  readHooksJsonRemoteWithRaw,
  writeHooksJsonRemote
} from '../../agent-hooks/installation/configuration/hooks-json-remote'
import { writeManagedScriptRemote } from '../../agent-hooks/installation/scripts/managed-script-write-remote'
import type { AntigravityEvent } from './hook-events'
import { getManagedScript } from './hook-script'
import { buildInstalledConfig, createAntigravityManagedCommandMatcher } from './hooks-json-bundle'
import { installRemoteAntigravityTuiStateSettings } from './tui-state-settings'

const MAX_REMOTE_INSTALL_CAS_ATTEMPTS = 3

function remoteErrorStatus(configPath: string, detail: string): AgentHookInstallStatus {
  return {
    agent: 'antigravity',
    state: 'error',
    configPath,
    managedHooksPresent: false,
    detail
  }
}

export async function installAntigravityHooksRemote(
  sftp: SFTPWrapper,
  remoteHome: string,
  posixCommandForEvent: (scriptPath: string, event: AntigravityEvent) => string
): Promise<AgentHookInstallStatus> {
  const home = remoteHome.replace(/\/$/, '')
  const remoteConfigPath = `${home}/.gemini/config/hooks.json`
  const remoteScriptPath = `${home}/.orca/agent-hooks/antigravity-hook.sh`
  try {
    const isManagedCommand = createAntigravityManagedCommandMatcher()
    for (let attempt = 0; attempt < MAX_REMOTE_INSTALL_CAS_ATTEMPTS; attempt++) {
      const snapshot = await readHooksJsonRemoteWithRaw(sftp, remoteConfigPath)
      if (!snapshot.config) {
        return remoteErrorStatus(remoteConfigPath, 'Could not parse remote Antigravity hooks.json')
      }
      if (attempt === 0) {
        await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
      }
      buildInstalledConfig(
        snapshot.config,
        (event) => posixCommandForEvent(remoteScriptPath, event),
        isManagedCommand,
        undefined,
        snapshot.raw
      )
      const wrote = await writeHooksJsonRemote(sftp, remoteConfigPath, snapshot.config, {
        computedFrom: snapshot.raw
      })
      if (wrote) {
        await installRemoteAntigravityTuiStateSettings(sftp, remoteHome)
        return {
          agent: 'antigravity',
          state: 'installed',
          configPath: remoteConfigPath,
          managedHooksPresent: true,
          detail: null
        }
      }
    }
    return remoteErrorStatus(
      remoteConfigPath,
      `${remoteConfigPath} kept changing while Orca updated it`
    )
  } catch (err) {
    return remoteErrorStatus(remoteConfigPath, errorMessage(err))
  }
}
