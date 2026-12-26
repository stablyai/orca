// A late answer about another terminal took this one's account line away: only the opening on screen may count.
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { expect, it } from 'vitest'
import {
  createFakeRpcClient,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { MobileSessionTab } from './mobile-session-tabs'
import { useMobileSessionBulkClose } from './use-mobile-session-bulk-close'

type Scope = Parameters<typeof useMobileSessionBulkClose>[0]

const pendingTab = (id: string): MobileSessionTab => ({
  type: 'terminal',
  id,
  title: id,
  isActive: true,
  leafId: `leaf-${id}`,
  launchAgent: 'claude',
  terminal: null
})

let answered = false
const noop = (): void => {}
const attemptRef = { current: null }

function Harness({ client, tab }: { client: FakeRpcClient; tab: MobileSessionTab }) {
  const scope = {
    route: { worktreeId: 'w1' },
    connection: { client, connState: 'connected' },
    tabState: { sessionTabs: [], sessionTabsRef: { current: [] }, activeSessionTabIdRef: {} },
    documents: { markdownDocsRef: {} },
    selection: { pendingTerminalActivationAttemptRef: attemptRef, activeSessionTab: tab },
    feedback: { scheduleDelayedAction: noop },
    tabApplication: { orphanedMarkdownTabIdsRef: {}, applySessionTabs: noop },
    tabReconciliation: { fetchSessionTabs: noop },
    tabSwitching: {},
    closeActions: {},
    hostFeatures: { agentSessionHostSupport: { keepsAccounts: true } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields here.
  answered = Boolean(useMobileSessionBulkClose(scope as unknown as Scope).pendingTerminalAnswer)
  return null
}

it('counts only the answer to the opening of the terminal on screen', async () => {
  const client = createFakeRpcClient()
  const [a, b] = [pendingTab('a'), pendingTab('b')]
  const show = (tab: MobileSessionTab) => createElement(Harness, { client, tab })
  const answer = (index: number, ok: boolean) =>
    act(async () => {
      const _meta = { runtimeId: 'r1' }
      const error = { code: 'failed', message: 'refused' }
      const id = `rpc-${index}`
      client.requests[index]!.resolve(
        ok ? { id, ok, result: { tabs: [] }, _meta } : { id, ok: false, error, _meta }
      )
    })
  let screen: ReturnType<typeof create>
  await act(async () => {
    screen = create(show(a))
  })
  await act(async () => screen.update(show(b)))
  expect(client.requests).toHaveLength(2)

  // B first, then the late A.
  await answer(1, true)
  expect(answered).toBe(true)
  await answer(0, true)
  expect(answered).toBe(true)

  // Back to A: neither B's answer nor A's earlier one speaks for this opening.
  await act(async () => screen.update(show(a)))
  expect(answered).toBe(false)
  // To B and back again, so A's previous opening is still out when the new one starts.
  await act(async () => screen.update(show(b)))
  await act(async () => screen.update(show(a)))
  expect(client.requests).toHaveLength(5)
  await answer(2, true)
  await answer(3, true)
  expect(answered).toBe(false)
  await answer(4, false)
  expect(answered).toBe(true)
  await act(async () => screen.unmount())
})
