// A tap on Try again must start a refused terminal exactly once: a reconnect or a late answer of an
// earlier start must neither start the agent a second time nor replace what the last start said.
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { mountFixture } from '../../test-support/mount-fixture'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { MobileSessionTab } from './mobile-session-tabs'
import { useMobileSessionBulkClose } from './use-mobile-session-bulk-close'

type Scope = Parameters<typeof useMobileSessionBulkClose>[0]

const UNREADABLE = "Couldn't read the OpenCode account"
const REMOVED = "OpenCode account removed\nThis terminal's conversation was deleted with it."
const refused = (message: string, data?: unknown): RpcResponse => ({
  id: 'activate',
  ok: false,
  error: { code: 'runtime_error', message, data },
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
        closeActions: {}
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
  await answer(2, refused(REMOVED, { final: true }))
  expect(screen?.pendingTerminalAccountRefusal).toMatchObject({ reason: 'removed', final: true })

  // Started elsewhere, then asleep again: the old refusal is over.
  await show('connected', { ...pending, terminal: 'term-1' })
  await show('connected')
  expect(reason()).toBeNull()
  expect(answers).toHaveLength(4)
})
