// @vitest-environment happy-dom
import { render, cleanup } from '@testing-library/react'
import { createElement, Fragment } from 'react'
import type * as React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useMovableStructuredChat } from './use-movable-structured-chat'
import { NativeChatMoveContext } from './native-chat-move-context'
import { NativeChatComposerComputer } from '../composer/controls/NativeChatComposerComputer'
import { createChatMoveChecks } from './chat-move-checks'

import { NativeChatMoveHosts } from './NativeChatMoveHosts'
const work = vi.hoisted(() => ({
  workerReads: 0,
  paired: false,
  classifications: 0,
  environments: Array.from({ length: 10 }, () => ({
    get sshAccess() {
      work.classifications++
      return {}
    }
  }))
}))
// Sample one client snapshot per render, independent of React's development rechecks.
vi.mock('react', async (load) => ({
  ...(await load<typeof React>()),
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read()
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      runtimeEnvironments: work.paired ? [{ id: 'desktop' }] : work.environments,
      get runtimeAgentOrchestrationByPaneKey() {
        work.workerReads++
        return {}
      }
    })
  }
}))
vi.mock('@/components/machine-identity/use-published-machine-name', () => ({
  usePublishedMachineName: () => 'Laptop'
}))
vi.mock('@/app-shell/startup/lazy-with-retry', () => ({ lazyWithRetry: () => null }))
vi.mock('@/i18n/use-translate', () => ({ useTranslate: () => () => '' }))
afterEach(cleanup)
function Pane() {
  const chat = useMovableStructuredChat({
    pane: { sessionId: 'chat-test', target: { kind: 'local' }, agent: 'claude' },
    stays: true
  })
  return createElement(
    NativeChatMoveContext,
    { value: chat },
    createElement(NativeChatComposerComputer, {
      hostId: 'local',
      name: 'Laptop',
      repoId: undefined,
      canMove: true,
      hiddenWhenNarrow: ''
    })
  )
}
it.each([10, 100])('does no per-pane eligibility work without a move host at %i panes', (count) => {
  work.paired = false
  work.workerReads = work.classifications = 0
  const panes = () =>
    createElement(
      Fragment,
      null,
      ...Array.from({ length: count }, (_, key) => createElement(Pane, { key }))
    )
  const view = render(createElement(NativeChatMoveHosts, { enabled: false }, panes()))
  expect.soft(work.workerReads, 'disabled').toBe(0)
  expect(work.classifications).toBe(0)
  work.workerReads = 0
  view.rerender(createElement(NativeChatMoveHosts, { enabled: true }, panes()))
  expect.soft(work.workerReads, 'unpaired').toBe(0)
  expect(work.classifications).toBe(10)
  work.classifications = 0
  work.workerReads = 0
  view.rerender(createElement(NativeChatMoveHosts, { enabled: true }, panes()))
  expect(work.classifications).toBe(0)
  expect.soft(work.workerReads).toBe(0)
  work.paired = true
  work.workerReads = 0
  view.rerender(createElement(NativeChatMoveHosts, { enabled: true }, panes()))
  expect(work.workerReads).toBe(count)
})

it.each([10, 100])(
  'reads only a linear number of keys when dropping a host from %i',
  async (count) => {
    const checks = createChatMoveChecks(
      async () => ({ reason: 'invalid' }),
      () => {}
    )
    const keys = Array.from({ length: count }, (_, i) => String(i))
    checks.reach(keys)
    await Promise.resolve()
    let reads = 0
    checks.reach(
      new Proxy(keys.slice(1), {
        get(target, key, receiver) {
          if (typeof key === 'string' && /^\d+$/.test(key)) {
            reads++
          }
          return Reflect.get(target, key, receiver)
        }
      })
    )
    expect(reads).toBeLessThanOrEqual(count * 2)
  }
)
