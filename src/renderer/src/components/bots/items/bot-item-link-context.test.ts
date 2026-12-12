import { expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import { resolveBotItemWebLinkSource } from './bot-item-link-context'

const viewed = (overrides: Partial<AppState>): AppState =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver reads only the view, the active workspace and its host, and its tab groups.
  ({
    activeView: 'terminal',
    activeWorktreeId: 'wt-viewed',
    activeWorkspaceExecutionHostId: 'local',
    groupsByWorktree: { 'wt-viewed': [{ id: 'group-viewed', activeTabId: 'tab-viewed' }] },
    activeGroupIdByWorktree: { 'wt-viewed': 'group-viewed' },
    unifiedTabsByWorktree: { 'wt-viewed': [{ id: 'tab-viewed', groupId: 'group-viewed' }] },
    ...overrides
  }) as AppState

const localHost = 'local'

it('opens beside the focused tab of the workspace on screen when it runs on the bot host', () => {
  expect(resolveBotItemWebLinkSource(viewed({}), localHost)).toEqual({
    worktreeId: 'wt-viewed',
    sourceTabId: 'tab-viewed'
  })
})

it('keeps the bot context off the workspace view, where the active workspace is hidden', () => {
  expect(resolveBotItemWebLinkSource(viewed({ activeView: 'tasks' }), localHost)).toBeNull()
})

it("keeps the bot's host browser when the viewed workspace runs elsewhere", () => {
  expect(resolveBotItemWebLinkSource(viewed({}), 'runtime:env-1')).toBeNull()
  expect(
    resolveBotItemWebLinkSource(viewed({ activeWorkspaceExecutionHostId: 'ssh:box' }), localHost)
  ).toBeNull()
})
