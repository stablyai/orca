import { join } from 'node:path'
import { directoryAccountBinding, type AcpAccountBinding } from '../acp/launch/acp-account-binding'
import {
  getManagedDataAccountService,
  type ManagedDataAccountService
} from '../managed-data-accounts/service'

type AccountReader = Pick<ManagedDataAccountService, 'list' | 'environmentForAccount'>

/** New Devin chats start on the selected saved profile; with none, on the launch environment's home.
 *  `<root>/devin/cli` holds the sign-in and sessions; on Windows the CLI reads %APPDATA%, not XDG. */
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
      const path = selected
        ? accounts.environmentForAccount('devin', selected).XDG_DATA_HOME
        : undefined
      return path ? { variable, path } : binding.resolve(input)
    }
  }
}
