import { vi } from 'vitest'
import { AgyAccountSelection } from '../../antigravity/agy-account-selection'
import * as accountHost from '../../antigravity/native-account-host'
import { AntigravityAccountService } from '../../antigravity/native-account-service'
import type { StoredAntigravityAccount } from '../../antigravity/native-account-store'
import { parseAntigravityNativeCredential } from '../../antigravity/native-credential-codec'

export const START = Date.parse('2026-12-01T12:00:00Z')

function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

export function fakeCredential(email: string, sub: string, refreshToken: string): string {
  return JSON.stringify({
    authMethod: 'oauth-personal',
    token: {
      access_token: `access-${sub}`,
      refresh_token: refreshToken,
      id_token: fakeJwt({ email, sub }),
      expiry_date: START + 3_600_000
    }
  })
}

export const SAVED_ACCOUNT: StoredAntigravityAccount = {
  id: 'saved',
  email: 'saved@example.test',
  subject: null,
  authMethod: 'oauth-personal',
  credentials: fakeCredential('saved@example.test', 'sub-saved', 'ref-saved'),
  createdAt: START,
  updatedAt: START
}

export function installDirectLogin(controls: { email: string }, record: (event: string) => void) {
  const write = vi.fn(async () => {})
  const saved: StoredAntigravityAccount[] = []
  const selection = new AgyAccountSelection()
  const service = new AntigravityAccountService(
    {
      read: async () => {
        const vault = { selectedAccountId: null, accounts: saved }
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
  return { selection, write, saved }
}
