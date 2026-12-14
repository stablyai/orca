import { join } from 'node:path'
import { isSharedDevinAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { directoryAccountBinding, type AcpAccountBinding } from '../acp/launch/acp-account-binding'
import {
  getManagedDataAccountService,
  type ManagedDataAccountService
} from '../managed-data-accounts/service'

type AccountReader = Pick<ManagedDataAccountService, 'list' | 'environmentForAccount'>

/** New Devin chats share `<root>/devin/sessions` via DEVIN_SESSIONS_DIR while keeping per-account
 *  credentials in `<root>/devin/<id>/data`; on Windows the CLI reads %APPDATA%, not XDG. */
export function devinAcpAccountBinding(
  managedAccounts: () => AccountReader = getManagedDataAccountService,
  platform: NodeJS.Platform = process.platform
): AcpAccountBinding {
  const variable = platform === 'win32' ? 'APPDATA' : 'XDG_DATA_HOME'
  const binding = directoryAccountBinding(variable, (homePath) =>
    platform === 'win32' ? join(homePath, 'AppData', 'Roaming') : join(homePath, '.local', 'share')
  )
  return {
    ...binding,
    recordsLaunchHome: true,
    resolve: async (input) => {
      const accounts = managedAccounts()
      const selected = accounts.list('devin').activeAccountId
      const env = selected ? accounts.environmentForAccount('devin', selected) : undefined
      return env?.DEVIN_SESSIONS_DIR
        ? { variable, path: env.DEVIN_SESSIONS_DIR }
        : env?.XDG_DATA_HOME
          ? { variable, path: env.XDG_DATA_HOME }
          : binding.resolve(input)
    },
    environment: (home, env) => {
      if (!isSharedDevinAccountHome(home)) {
        return binding.environment(home, env)
      }
      const accounts = managedAccounts()
      const selected = accounts.list('devin').activeAccountId
      if (!selected) {
        throw new Error('Select a saved Devin account to resume this shared conversation.')
      }
      const sel = accounts.environmentForAccount('devin', selected)
      return {
        ...env,
        [variable]: sel.XDG_DATA_HOME,
        DEVIN_SESSIONS_DIR: env.DEVIN_SESSIONS_DIR || home.path
      }
    },
    prepare: async (env) => {
      if (
        env.DEVIN_SESSIONS_DIR &&
        isSharedDevinAccountHome({ variable, path: env.DEVIN_SESSIONS_DIR })
      ) {
        const active = managedAccounts().list('devin').activeAccountId
        return active ? { key: active, target: active } : { foreign: true }
      }
      return { foreign: true }
    }
  }
}
