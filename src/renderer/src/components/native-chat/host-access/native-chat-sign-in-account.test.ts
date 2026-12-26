import { expect, it } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { NativeChatClaudePin } from '../claude-account/use-native-chat-claude-account'
import type { NativeChatHostSetup } from './native-chat-host-setup'
import { activeManagedSignInAccountId } from './native-chat-sign-in-account'
import { nativeChatSetupAction } from './native-chat-sign-in-notice'

const LOCAL = { kind: 'local' } as const
const account = (id: string) => ({
  id,
  email: `${id}@example.test`,
  authMethod: 'subscription-oauth' as const,
  managedAuthPath: '',
  createdAt: 1,
  lastAuthenticatedAt: 1,
  updatedAt: 1
})
const settings = {
  ...getDefaultSettings('/home/test'),
  claudeManagedAccounts: [account('pinned'), account('selected')],
  activeClaudeManagedAccountId: 'selected'
}
const signsIn = (claudePin: NativeChatClaudePin, failedOn: 'managed' | 'system' = 'managed') =>
  activeManagedSignInAccountId(settings, {
    agent: 'claude',
    account: failedOn,
    target: LOCAL,
    claudePin
  })

// Signing in another account would put a login the user didn't choose behind that account.
it("signs a pinned chat in to its pinned account, never this computer's selected one", () => {
  const pin = { accountId: 'pinned', saved: true }
  expect(signsIn(pin)).toBe('pinned')
  expect(signsIn(pin, 'system')).toBe('pinned')
  expect(signsIn({ accountId: 'removed', saved: false })).toBeNull()
  expect(signsIn('unknown')).toBeNull()
  expect(signsIn(undefined)).toBe('selected')
})

it("offers a pinned account's refusal only the pinned account's own sign-in", () => {
  const setup: NativeChatHostSetup = {
    signIn: { signingIn: false, signIn: () => {} },
    install: null
  }
  const offered = (view: NativeChatHostSetup) =>
    nativeChatSetupAction('claudeBotAccountUnavailable', view)
  expect(offered({ ...setup, signsInPinnedAccount: true })).toBeDefined()
  expect(offered(setup)).toBeUndefined()
})
