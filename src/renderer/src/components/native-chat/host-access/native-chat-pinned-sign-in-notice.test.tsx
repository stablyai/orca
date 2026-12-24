// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { structuredSessionNotices } from '../messages/notices/native-chat-structured-session-notices'
import { useNativeChatHostSetup } from './native-chat-host-setup'

const signedInto = vi.hoisted((): string[] => [])
vi.mock('@/lib/provider-accounts/claude-account-sign-in', () => ({
  signInToClaudeAccount: async (accountId: string) => {
    signedInto.push(accountId)
    return true
  }
}))

const LOCAL = { kind: 'local' } as const
const REMOTE = { kind: 'environment', environmentId: 'env-1' } as const
const ITEMS: never[] = []
const FACTS: never[] = []
const noop = () => {}
const account = (id: string) => ({
  id,
  email: `${id}@example.test`,
  authMethod: 'subscription-oauth' as const,
  managedAuthPath: '',
  createdAt: 1,
  lastAuthenticatedAt: 1,
  updatedAt: 1
})

beforeEach(() => {
  signedInto.length = 0
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      claudeManagedAccounts: [account('acct-a'), account('acct-b')],
      activeClaudeManagedAccountId: 'acct-b'
    }
  })
})
afterEach(cleanup)

type Pin = Parameters<typeof useNativeChatHostSetup>[0]['claudePin']

/** The composer's notice for a chat signed out on its saved account. */
function signedOutNotice(claudePin: Pin, target: RuntimeClientTarget = LOCAL) {
  const { result } = renderHook(() =>
    useNativeChatHostSetup({
      agent: 'claude',
      sessionId: 's1',
      target,
      worktreeId: 'wt-1',
      account: 'managed',
      hasSignInNotice: true,
      failure: null,
      startFailures: FACTS,
      journalItems: ITEMS,
      onRechecked: noop,
      claudePin
    })
  )
  const [notice] = structuredSessionNotices({
    launch: {
      lifecycle: 'failed',
      failure: {
        kind: 'refused',
        code: 'agent_session_operation_invalid',
        details: { reason: 'notSignedIn', account: 'managed' }
      },
      retry: noop
    },
    agentLabel: 'Claude',
    sessionError: null,
    composerError: null,
    setup: result.current
  })
  return notice
}

it("a pinned chat's notice names and signs in its pinned account", async () => {
  const notice = signedOutNotice({ accountId: 'acct-a', saved: true })
  expect(notice.text).toBe("Claude isn't signed in on acct-a@example.test.")
  await act(async () => notice.signIn?.button?.onClick())
  expect(signedInto).toEqual(['acct-a'])
})

it.each<[string, Pin, RuntimeClientTarget]>([
  ['was removed', { accountId: 'acct-gone', saved: false }, LOCAL],
  ['was removed but is still listed here', { accountId: 'acct-a', saved: false }, LOCAL],
  ['is not known yet', 'unknown', LOCAL],
  ['is on a paired computer', { accountId: 'acct-a', saved: true }, REMOTE]
])('offers no other account to sign in while the pinned account %s', (_why, pin, target) => {
  const notice = signedOutNotice(pin, target)
  expect(notice.signIn).toBeUndefined()
  expect(notice.text).not.toContain('acct-b')
})

it('a chat with no pin still names and signs in the selected account', async () => {
  const notice = signedOutNotice(undefined)
  expect(notice.text).toBe("Claude isn't signed in on acct-b@example.test.")
  await act(async () => notice.signIn?.button?.onClick())
  expect(signedInto).toEqual(['acct-b'])
})
