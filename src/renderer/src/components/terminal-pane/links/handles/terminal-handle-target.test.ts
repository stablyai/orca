import { expect, it } from 'vitest'
import { findTerminalHandleTarget, type TerminalHandleFocusState } from './terminal-handle-target'

const remoteHandle = 'term_abc'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only these tab and PTY fields.
const state = {
  tabsByWorktree: { 'wt-remote': [{ id: 'tab-1', ptyId: null }] },
  ptyIdsByTabId: { 'tab-1': [`remote:env-1@@${remoteHandle}`] },
  terminalLayoutsByTabId: { 'tab-1': { activeLeafId: null, ptyIdsByLeafId: {} } }
} as unknown as TerminalHandleFocusState

it('finds a remote terminal when the link came from a local pane', () => {
  expect(findTerminalHandleTarget(remoteHandle, state, null)).toBeNull()
  expect(findTerminalHandleTarget(remoteHandle, state, undefined)).toMatchObject({
    worktreeId: 'wt-remote',
    tabId: 'tab-1',
    executionHostId: 'runtime:env-1'
  })
})

it('keeps the source environment when it matches', () => {
  expect(findTerminalHandleTarget(remoteHandle, state, 'env-1')).toMatchObject({
    worktreeId: 'wt-remote',
    tabId: 'tab-1',
    executionHostId: 'runtime:env-1'
  })
})
