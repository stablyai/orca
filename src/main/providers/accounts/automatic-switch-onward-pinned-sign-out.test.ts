import { afterEach, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { installClaudeAccountPins } from '../../claude-accounts/profiles/routing/claude-account-pins'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import type { AutomaticAccountSwitchCut } from './automatic-switch-adapter'
import { markManagedOnwardSignedOut } from './automatic-switch-onward-cuts'

const NOW = 1_800_000_000_000

afterEach(() => installClaudeAccountPins(undefined))

it('never marks the host account signed out for a batch with a chat pinned since collection', async () => {
  const record = agentSessionRecordFixture({ sessionId: 'chat-1', provider: 'claude' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sign-out mark reads only the record and the onward sign-out time
  const cut = { id: 'chat-1', record, onward: { signedOutAt: NOW } } as AutomaticAccountSwitchCut
  const marked: string[] = []
  const deps = {
    settings: () => getDefaultSettings('/tmp'),
    lane: {
      accounts: () => [{ id: 'host-acct', lastAuthenticatedAt: 0 }],
      hostId: () => 'host-acct'
    },
    markSignedOut: (accountId: string) => {
      marked.push(accountId)
    },
    canPrepare: () => true
  }
  const mark = () =>
    markManagedOnwardSignedOut(
      'claude',
      'host-acct',
      { lastAuthenticatedAt: 0 },
      [cut],
      0,
      () => true,
      deps
    )

  installClaudeAccountPins({
    bot: (ws) => (ws === record.location.workspaceId ? 'bot-acct' : null)
  })
  expect(await mark()).toBeNull()
  expect(marked).toEqual([])

  // Unpinned, the same batch still marks the host account it signed out of.
  installClaudeAccountPins(undefined)
  await mark()
  expect(marked).toEqual(['host-acct'])
})
