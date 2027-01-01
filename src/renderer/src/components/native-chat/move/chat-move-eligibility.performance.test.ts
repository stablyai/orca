// @vitest-environment happy-dom
import { render, cleanup } from '@testing-library/react'
import { createElement, Fragment } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { useMovableStructuredChat } from './use-movable-structured-chat'
import { useMovableChat } from './NativeChatMoveButton'
import { createChatMoveChecks } from './chat-move-checks'

import { NativeChatMoveHosts } from './NativeChatMoveHosts'
const work = vi.hoisted(() => ({
  selectors: 0,
  classifications: 0,
  environments: Array.from({ length: 10 }, () => ({
    get sshAccess() {
      work.classifications++
      return {}
    }
  }))
}))
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKeyWhen: (enabled: boolean) => (enabled ? work.environments : null),
  useAppStoreEntry: (_field: string, id: string | null) => {
    if (id !== null) {
      work.selectors++
    }
  }
}))
vi.mock('@/app-shell/platform/web-client-location', () => ({ isWebClientLocation: () => false }))
vi.mock('@/app-shell/startup/lazy-with-retry', () => ({ lazyWithRetry: () => null }))
vi.mock('@/i18n/use-translate', () => ({ useTranslate: () => () => '' }))
afterEach(cleanup)
function Pane() {
  const chat = useMovableStructuredChat({
    pane: { sessionId: 'chat-test', target: { kind: 'local' }, agent: 'claude' },
    stays: true
  })
  const footer = useMovableChat(true)
  return chat || footer ? 'offered' : null
}
it.each([10, 100])('does no per-pane eligibility work without a move host at %i panes', (count) => {
  work.selectors = work.classifications = 0
  const panes = createElement(
    Fragment,
    null,
    ...Array.from({ length: count }, (_, key) => createElement(Pane, { key }))
  )
  const view = render(createElement(NativeChatMoveHosts, { enabled: false }, panes))
  expect(work).toMatchObject({ selectors: 0, classifications: 0 })
  view.rerender(createElement(NativeChatMoveHosts, { enabled: true }, panes))
  expect(work).toMatchObject({ selectors: 0, classifications: 10 })
  work.classifications = 0
  view.rerender(
    createElement(
      NativeChatMoveHosts,
      {
        enabled: true
      },
      createElement(Fragment, { key: 'new' }, panes)
    )
  )
  expect.soft(view.container.textContent).toBe('')
  expect(work).toMatchObject({ selectors: 0, classifications: 0 })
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
