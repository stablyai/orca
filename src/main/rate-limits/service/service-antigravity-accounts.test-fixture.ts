import { vi } from 'vitest'
import { AgyAccountSelection } from '../../antigravity/agy-account-selection'
import * as accountHost from '../../antigravity/native-account-host'
import { AntigravityAccountService } from '../../antigravity/native-account-service'
import { parseAntigravityNativeCredential } from '../../antigravity/native-credential-codec'

export function installDirectLogin(controls: { email: string }, record: (event: string) => void) {
  const write = vi.fn(async () => {})
  const selection = new AgyAccountSelection()
  const service = new AntigravityAccountService(
    {
      read: async () => {
        const vault = { selectedAccountId: null, accounts: [] }
        selection.note(vault)
        return vault
      },
      write
    },
    {
      read: async () => {
        record('prompt')
        return null
      },
      readWithoutPrompt: async () => {
        record(controls.email)
        return {
          credential: parseAntigravityNativeCredential(
            JSON.stringify({
              auth_method: 'oauth-personal',
              id_token_email: controls.email,
              token: { access_token: 'synthetic' }
            })
          )
        }
      },
      write
    }
  )
  vi.spyOn(accountHost, 'getAntigravityAccountVaultPath').mockReturnValue('/test/vault')
  vi.spyOn(accountHost, 'getAntigravityAccountService').mockImplementation(async () => {
    record('service')
    return service
  })
  return { selection, write }
}
