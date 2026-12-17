import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { handleRunningAntigravityTerminalsAfterSwitch } from './antigravity-account-switch-sessions'

vi.mock('sonner', () => ({ toast: { dismiss: () => {} } }))

it.each([100, 1_000])('clears %i listed queued restarts with one map update', (size) => {
  const previous = useAppStore.getState()
  const terminals = Array.from({ length: size }, (_, index) => ({
    ptyId: `pty-${index}`,
    accountId: 'previous'
  }))
  previous.queuePaneAccountRestarts(
    terminals.map((terminal) => terminal.ptyId),
    'antigravity'
  )
  previous.queuePaneAccountRestarts(['codex'], 'codex')
  let entriesVisited = 0
  const pending = new Proxy(useAppStore.getState().pendingPaneAccountRestarts, {
    ownKeys(target) {
      const keys = Reflect.ownKeys(target)
      entriesVisited += keys.length
      return keys
    }
  })
  useAppStore.setState({ pendingPaneAccountRestarts: pending })
  let publications = 0
  const unsubscribe = useAppStore.subscribe(() => {
    publications++
  })
  try {
    const change = {
      previousAccountId: 'previous',
      accountId: 'next',
      terminals,
      accountEmails: {},
      keepRunning: true as const
    }
    handleRunningAntigravityTerminalsAfterSwitch(change)
    expect({ publications, entriesVisited }).toEqual({ publications: 1, entriesVisited: size + 1 })
    expect(useAppStore.getState().pendingPaneAccountRestarts).toEqual({ codex: 'codex' })

    handleRunningAntigravityTerminalsAfterSwitch(change)
    expect(publications).toBe(1)
  } finally {
    unsubscribe()
    useAppStore.setState(previous, true)
  }
})
