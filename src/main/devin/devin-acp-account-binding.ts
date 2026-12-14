import { join } from 'node:path'
import { isSharedDevinAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { directoryAccountBinding, type AcpAccountBinding } from '../acp/launch/acp-account-binding'
import {
  getManagedDataAccountService,
  type ManagedDataAccountService
} from '../managed-data-accounts/service'

type AccountReader = Pick<
  ManagedDataAccountService,
  'list' | 'environmentForAccount' | 'restoreOriginalEnvironment'
>

function cleanDevinEnv(
  env: Record<string, string>,
  accounts: Pick<AccountReader, 'restoreOriginalEnvironment'>
): Record<string, string> {
  const copy: Record<string, string | undefined> = { ...env }
  accounts.restoreOriginalEnvironment(copy)
  delete copy.ORCA_DATA_ACCOUNT_PROVIDER
  delete copy.ORCA_DATA_ACCOUNT_DATA_HOME
  delete copy.ORCA_DATA_ACCOUNT_STATE_HOME
  delete copy.ORCA_DATA_ACCOUNT_DEVIN_SESSIONS_DIR
  delete copy.ORCA_DATA_ACCOUNT_ORIGINAL_ENV
  const defined: Record<string, string> = {}
  for (const [k, v] of Object.entries(copy)) {
    if (v !== undefined) {
      defined[k] = v
    }
  }
  return defined
}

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
      const accounts = managedAccounts()
      const base = cleanDevinEnv(env, accounts)
      if (!isSharedDevinAccountHome(home)) {
        return binding.environment(home, base)
      }
      const selected = accounts.list('devin').activeAccountId
      if (!selected) {
        throw new Error('Select a saved Devin account to resume this shared conversation.')
      }
      const sel = accounts.environmentForAccount('devin', selected)
      return {
        ...base,
        [variable]: sel.XDG_DATA_HOME,
        DEVIN_SESSIONS_DIR: base.DEVIN_SESSIONS_DIR || home.path
      }
    },
    prepare: async (env) => {
      const dataHome = env[variable]
      if (!dataHome) {
        return { foreign: true }
      }
      const accounts = managedAccounts()
      const state = accounts.list('devin')
      const matched = state.accounts.find(
        (a) =>
          accounts.environmentForAccount('devin', a.id, state, { legacy: true }).XDG_DATA_HOME ===
          dataHome
      )
      if (!matched) {
        return { foreign: true }
      }
      return { key: matched.id, target: state.activeAccountId ?? matched.id }
    }
  }
}
