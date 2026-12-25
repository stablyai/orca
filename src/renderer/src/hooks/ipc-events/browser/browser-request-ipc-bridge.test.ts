// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { AppState } from '@/store/types'

const replies = vi.hoisted(() => vi.fn())
vi.mock('./browser-tab-layout-replies', () => ({
  browserCreatePageNaming: () => ({}),
  replyOnceInLayout: replies
}))
vi.mock('./browser-automation-bootstrap-lease', () => ({
  acquireBrowserAutomationBootstrapLease: () => {}
}))

import { useAppStore } from '@/store'
import { registerBrowserRequestIpcBridge } from './browser-request-ipc-bridge'

// The long timeout leaves room for the real handlers import below.
it('opens a tab in the workspace active when its request arrived, not the one active once handlers load', async () => {
  let requestTab: (data: { requestId: string; url: string }) => void = () => {}
  const subscribe = () => () => {}
  Object.assign(window, {
    api: {
      ui: {
        onRequestRemoteCliBrowserScope: subscribe,
        onRequestTabSetProfile: subscribe,
        onRequestTabClose: subscribe,
        onRequestTabCreate: (listener: typeof requestTab) => {
          requestTab = listener
          return () => {}
        },
        replyTabCreate: replies
      }
    }
  })
  const openedIn: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these members.
  useAppStore.setState({
    activeWorktreeId: 'repo::/a',
    repos: [{ id: 'repo', path: '/a' }],
    worktreesByRepo: {
      repo: ['repo::/a', 'repo::/b'].map((id) => ({ id, repoId: 'repo', hostId: 'local' }))
    },
    getKnownWorktreeById: (id: string) => ({ id }),
    createBrowserTab: (worktreeId: string) => {
      openedIn.push(worktreeId)
      return { id: `tab-${openedIn.length}` }
    }
  } as unknown as Partial<AppState>)
  registerBrowserRequestIpcBridge([])

  requestTab({ requestId: 'cold', url: 'https://a.test' })
  useAppStore.setState({ activeWorktreeId: 'repo::/b' })
  // The handlers chunk is really imported here, which takes seconds on a busy machine.
  await vi.waitFor(() => expect(replies).toHaveBeenCalledTimes(1), { timeout: 30_000 })
  expect(openedIn).toEqual(['repo::/a'])

  requestTab({ requestId: 'warm', url: 'https://b.test' })
  expect(openedIn).toEqual(['repo::/a', 'repo::/b'])
}, 60_000)
