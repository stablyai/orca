// A tap on Try again must start a refused terminal exactly once: a reconnect or a late answer of an
// earlier start must neither start the agent a second time nor replace what the last start said.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/mount-fixture'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { MobileSessionTab } from './mobile-session-tabs'
import { useMobileSessionBulkClose } from './use-mobile-session-bulk-close'

type Scope = Parameters<typeof useMobileSessionBulkClose>[0]

const UNREADABLE = "Couldn't read the OpenCode account"
const REMOVED = "OpenCode account removed\nThis terminal's conversation was deleted with it."
const refused = (message: string): RpcResponse => ({
  id: 'activate',
  ok: false,
  error: { code: 'runtime_error', message },
  _meta: { runtimeId: 'host' }
})
const pending: MobileSessionTab = {
  type: 'terminal',
  id: 'tab::leaf',
  leafId: 'leaf',
  title: 'OpenCode',
  isActive: true,
  terminal: null
}

let renderer: ReactTestRenderer | undefined
afterEach(() => act(() => renderer?.unmount()))

it('starts a refused terminal once per tap, whatever a reconnect or a late answer does', async () => {
  const answers: ((reply: RpcResponse) => void)[] = []
  const client = {
    sendRequest: vi.fn(() => new Promise<RpcResponse>((resolve) => answers.push(resolve)))
  }
  const attempt: Scope['selection']['pendingTerminalActivationAttemptRef'] = { current: null }
  const applySessionTabs = vi.fn()
  const fetchSessionTabs = vi.fn()
  const scheduleDelayedAction = vi.fn()
  let screen: ReturnType<typeof useMobileSessionBulkClose> | undefined
  function Screen({
    connState,
    tab
  }: {
    connState: 'connected' | 'reconnecting'
    tab: MobileSessionTab
  }) {
    screen = useMobileSessionBulkClose(
      mountFixture<Scope>({
        route: { worktreeId: 'wt' },
        connection: { client, connState },
        tabState: { sessionTabs: [tab] },
        documents: {},
        selection: { pendingTerminalActivationAttemptRef: attempt, activeSessionTab: tab },
        feedback: { scheduleDelayedAction },
        tabApplication: { applySessionTabs },
        tabReconciliation: {
          fetchSessionTabs,
          pendingTerminalRecoveryContextKey: null,
          parkedPendingTerminalContext: null,
          retryPendingTerminalRecovery: async () => {}
        },
        tabSwitching: {},
        closeActions: {},
        hostFeatures: { agentSessionHostSupport: null }
      })
    )
    return null
  }
  const show = (connState: 'connected' | 'reconnecting', tab = pending): Promise<void> =>
    act(async () => {
      const element = createElement(Screen, { connState, tab: { ...tab } })
      if (renderer) {
        renderer.update(element)
      } else {
        renderer = create(element)
      }
    })
  const answer = (index: number, reply: RpcResponse): Promise<void> =>
    act(async () => answers[index]?.(reply))
  const reason = () => screen?.pendingTerminalAccountRefusal?.reason ?? null

  await show('connected')
  await answer(0, refused(UNREADABLE))
  expect(reason()).toBe('unreadable')

  // Parked over a reconnect and new tab lists.
  await show('reconnecting')
  await show('connected')
  await show('connected')
  expect(reason()).toBe('unreadable')
  expect(answers).toHaveLength(1)

  await act(async () => screen?.retryRefusedTerminal())
  expect(reason()).toBeNull()
  expect(answers).toHaveLength(2)

  // The connection drops before the answer; the next start's answer counts, the older one never.
  await show('reconnecting')
  await show('connected')
  expect(answers).toHaveLength(3)
  await answer(1, refused(UNREADABLE))
  expect(reason()).toBeNull()
  await answer(2, refused(REMOVED))
  expect(reason()).toBe('removed')

  // Started elsewhere, then asleep again: the old refusal is over.
  await show('connected', { ...pending, terminal: 'term-1' })
  await show('connected')
  expect(reason()).toBeNull()
  expect(answers).toHaveLength(4)
})

// A late answer about another terminal took this one's account line away: only the opening on screen may count.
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
