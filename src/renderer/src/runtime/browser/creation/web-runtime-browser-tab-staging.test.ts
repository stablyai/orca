import { expect, it, vi } from 'vitest'

const state = {
  browserTabsByWorktree: {} as Record<string, { id: string }[]>,
  browserPagesByWorkspace: {} as Record<string, { id: string }[]>,
  remoteBrowserPageHandlesByPageId: {} as Record<
    string,
    { environmentId: string; remotePageId: string; staged?: boolean }
  >
}

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => state } }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => state } }))
vi.mock('../../../store/index', () => ({ useAppStore: { getState: () => state } }))

const { hasAdoptedRemoteBrowserPage } = await import('./web-runtime-browser-tab-staging')

const args = { environmentId: 'env-1', worktreeId: 'wt-1', remotePageId: 'page-remote-1' }

function adoptedRow() {
  state.browserTabsByWorktree = { 'wt-1': [{ id: 'ws-adopted' }] }
  state.browserPagesByWorkspace = { 'ws-adopted': [{ id: 'page-local-adopted' }] }
  state.remoteBrowserPageHandlesByPageId = {
    'page-local-adopted': { environmentId: 'env-1', remotePageId: 'page-remote-1' }
  }
}

it('recognises a page the host snapshot already adopted under its own row', () => {
  adoptedRow()
  expect(hasAdoptedRemoteBrowserPage(args)).toBe(true)
})

it('does not treat a still-staged handle as adopted', () => {
  state.browserTabsByWorktree = { 'wt-1': [{ id: 'ws-staged' }] }
  state.browserPagesByWorkspace = { 'ws-staged': [{ id: 'page-local-staged' }] }
  state.remoteBrowserPageHandlesByPageId = {
    'page-local-staged': { environmentId: 'env-1', remotePageId: 'page-remote-1', staged: true }
  }
  expect(hasAdoptedRemoteBrowserPage(args)).toBe(false)
})

it('does not treat a user-closed staged tab (no adopted row) as adopted', () => {
  state.browserTabsByWorktree = { 'wt-1': [] }
  state.browserPagesByWorkspace = {}
  state.remoteBrowserPageHandlesByPageId = {}
  expect(hasAdoptedRemoteBrowserPage(args)).toBe(false)
})

it('ignores pages adopted under another worktree', () => {
  state.browserTabsByWorktree = { 'wt-2': [{ id: 'ws-adopted' }] }
  state.browserPagesByWorkspace = { 'ws-adopted': [{ id: 'page-local-adopted' }] }
  state.remoteBrowserPageHandlesByPageId = {
    'page-local-adopted': { environmentId: 'env-1', remotePageId: 'page-remote-1' }
  }
  expect(hasAdoptedRemoteBrowserPage(args)).toBe(false)
  expect(hasAdoptedRemoteBrowserPage({ ...args, worktreeId: 'wt-2' })).toBe(true)
})

it('does not borrow an adopted handle from another worktree for a staged handle here', () => {
  state.browserTabsByWorktree = {
    'wt-1': [{ id: 'ws-staged' }],
    'wt-2': [{ id: 'ws-adopted' }]
  }
  state.browserPagesByWorkspace = {
    'ws-staged': [{ id: 'page-local-staged' }],
    'ws-adopted': [{ id: 'page-local-adopted' }]
  }
  state.remoteBrowserPageHandlesByPageId = {
    'page-local-staged': { environmentId: 'env-1', remotePageId: 'page-remote-1', staged: true },
    'page-local-adopted': { environmentId: 'env-1', remotePageId: 'page-remote-1' }
  }
  expect(hasAdoptedRemoteBrowserPage(args)).toBe(false)
})

it('ignores pages adopted under another environment', () => {
  adoptedRow()
  state.remoteBrowserPageHandlesByPageId = {
    'page-local-adopted': { environmentId: 'env-other', remotePageId: 'page-remote-1' }
  }
  expect(hasAdoptedRemoteBrowserPage(args)).toBe(false)
})
