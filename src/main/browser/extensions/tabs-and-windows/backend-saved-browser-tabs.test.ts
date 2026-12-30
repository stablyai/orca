import { expect, it } from 'vitest'
import { watchSavedBrowserTabs } from '../../../backend/backend-saved-browser-tabs'
import {
  acceptSavedBrowserTabs,
  beginSavedBrowserTabLoad,
  createBackendSavedBrowserTabs
} from './backend-saved-browser-tabs'

it('retries a refused watch and resyncs once when a close update is missed', async () => {
  const session = {} as Electron.Session
  let tabs = {
    w0: [{ id: 't0', sessionPartition: 'p' }],
    w1: [{ id: 't1', sessionPartition: 'p' }]
  }
  let pages: Record<string, { id: string; url: string; title: string }[]> = {
    t0: [{ id: 'pg0', url: 'https://a.invalid', title: 'A' }],
    t1: [{ id: 'pg1', url: 'https://b.invalid', title: 'B' }]
  }
  let onWrite: ((host: string) => void) | undefined
  const store = {
    getWorkspaceSessionHostIds: () => ['local'],
    getWorkspaceSession: () => ({ browserTabsByWorktree: tabs, browserPagesByWorkspace: pages }),
    onWorkspaceSessionWritten: (fn: (host: string) => void) => (
      (onWrite = fn),
      () => (onWrite = undefined)
    )
  } as unknown as Parameters<typeof watchSavedBrowserTabs>[0]

  let watchCalls = 0
  let stop: (() => void) | undefined
  let dropNext = false
  const src = createBackendSavedBrowserTabs({
    async watchSavedBrowserTabs(watching) {
      watchCalls++
      if (watchCalls === 1) {
        throw new Error('queue full')
      }
      stop?.()
      stop = !watching
        ? undefined
        : watchSavedBrowserTabs(store, async (snap) => {
            if (dropNext) {
              dropNext = false
              return
            }
            acceptSavedBrowserTabs(snap)
          })
    }
  })

  src.connectionChanged(true)
  await beginSavedBrowserTabLoad(session, 'ext-1')
  expect(watchCalls).toBe(1)
  await beginSavedBrowserTabLoad(session, 'ext-2')
  expect(watchCalls).toBe(2)
  expect(Object.keys(src.getWorkspaceSession('local').browserPagesByWorkspace ?? {})).toEqual([
    't0',
    't1'
  ])

  dropNext = true
  tabs = { w0: [], w1: tabs.w1 }
  pages = { t1: pages.t1 }
  onWrite?.('local')
  expect(src.getWorkspaceSession('local').browserPagesByWorkspace?.t0).toBeDefined()

  pages = { t1: [{ ...pages.t1[0], title: 'B2' }] }
  onWrite?.('local')
  await Promise.resolve()
  expect(watchCalls).toBe(3)
  expect(src.getWorkspaceSession('local').browserPagesByWorkspace?.t0).toBeUndefined()
  expect(src.getWorkspaceSession('local').browserPagesByWorkspace?.t1?.[0].title).toBe('B2')
  stop?.()
  src.dispose()
})
