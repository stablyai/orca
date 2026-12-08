import { describe, expect, it } from 'vitest'
import { installHookStatusSessionTabsRepublish } from './hook-status-session-tabs-republish'
import type { AgentHookStatusRowMutation } from '../server/server-types'
import type { TabListRef } from '../../bots/team-share/teammate-rules'

describe('installHookStatusSessionTabsRepublish', () => {
  it('merges same-list pane keys and separates distinct lists without duplicating identical identities', () => {
    let emitMutation: ((mutation: AgentHookStatusRowMutation) => void) | undefined
    const touched: { list: TabListRef; statusPaneKeys: readonly string[] | undefined }[] = []
    const listsByPane = new Map<string, TabListRef>([
      ['pane-1', { workspaceId: 'wt-1', holder: undefined }],
      ['pane-2', { workspaceId: 'wt-1', holder: undefined }],
      ['pane-3', { workspaceId: 'wt-2', holder: undefined }]
    ])

    const uninstall = installHookStatusSessionTabsRepublish(
      {
        subscribeStatusRowMutations: (listener) => {
          emitMutation = listener
          return () => {
            emitMutation = undefined
          }
        },
        subscribeStatusFreshness: () => () => {}
      },
      () => ({
        getStatusTabList: (identity) => listsByPane.get(identity.paneKey) ?? null,
        scheduleSessionTabListAgentStatusHeartbeat: () => {},
        touchSessionTabList: (list, options) => {
          touched.push({ list, statusPaneKeys: options?.statusPaneKeys })
        }
      })
    )

    emitMutation?.({
      before: { paneKey: 'pane-1', worktreeId: 'wt-1', terminalHandle: 'term-1' },
      after: { paneKey: 'pane-1', worktreeId: 'wt-1', terminalHandle: 'term-1' }
    })
    expect(touched).toEqual([
      { list: { workspaceId: 'wt-1', holder: undefined }, statusPaneKeys: ['pane-1'] }
    ])

    touched.length = 0
    emitMutation?.({
      before: { paneKey: 'pane-1', worktreeId: 'wt-1' },
      after: { paneKey: 'pane-2', worktreeId: 'wt-1' }
    })
    expect(touched).toEqual([
      { list: { workspaceId: 'wt-1', holder: undefined }, statusPaneKeys: ['pane-1', 'pane-2'] }
    ])

    touched.length = 0
    emitMutation?.({
      before: { paneKey: 'pane-1', worktreeId: 'wt-1' },
      after: { paneKey: 'pane-3', worktreeId: 'wt-2' }
    })
    expect(touched).toEqual([
      { list: { workspaceId: 'wt-1', holder: undefined }, statusPaneKeys: ['pane-1'] },
      { list: { workspaceId: 'wt-2', holder: undefined }, statusPaneKeys: ['pane-3'] }
    ])

    uninstall()
  })
})
