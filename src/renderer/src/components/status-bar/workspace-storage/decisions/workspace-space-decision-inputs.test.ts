import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { describe, expect, it } from 'vitest'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import {
  getWorkspaceSpaceWindowStateOwners,
  groupWorkspaceSpaceDecisionInputs,
  type WindowStateOwnerHints
} from './workspace-space-decision-inputs'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getWorkspaceSpaceWorktreeIdentity } from '../manager/workspace-space-delete-selection'

type Row = Pick<WorkspaceSpaceWorktree, 'worktreeId' | 'executionHostId'>
const box = toRuntimeExecutionHostId('box')
const local: Row = { worktreeId: 'repo::/work/a', executionHostId: LOCAL_EXECUTION_HOST_ID }
const paired: Row = { worktreeId: 'repo::/work/a', executionHostId: box }
const tab: TerminalTab = {
  id: 'tab-1',
  ptyId: null,
  worktreeId: 'repo::/work/a',
  title: 'Terminal',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 0
}
const tabs = { 'repo::/work/a': [tab] }
const base = {
  agentStatusByPaneKey: acceptedAgentStatuses([]),
  migrationUnsupportedByPtyId: {}
}

describe('groupWorkspaceSpaceDecisionInputs', () => {
  it('gives same-ID rows on two hosts separate buckets and the window state to the host the catalog lists', () => {
    const files = [
      { id: 'f1', worktreeId: local.worktreeId, isDirty: true },
      {
        id: 'f2',
        worktreeId: local.worktreeId,
        isDirty: true,
        sourceControlOwnerHostId: local.executionHostId
      }
    ]
    const grouped = groupWorkspaceSpaceDecisionInputs(
      [local, paired],
      tabs,
      { ...base, openFiles: files },
      {
        activeWorktreeId: null,
        activeExecutionHostId: null,
        hasCatalogRecord: (row) => row === paired
      }
    )
    const ids = (row: Row) =>
      grouped.get(getWorkspaceSpaceWorktreeIdentity(row))?.openFiles.map((file) => file.id)
    expect(ids(paired)).toEqual(['f1'])
    expect(ids(local)).toEqual(['f2'])
  })

  it('gives terminal and browser tabs to the active workspace, then the catalog host, then the first row', () => {
    const rows = [local, paired]
    const own = (hints: Partial<WindowStateOwnerHints>) =>
      getWorkspaceSpaceWindowStateOwners(rows, {
        activeWorktreeId: null,
        activeExecutionHostId: null,
        hasCatalogRecord: () => false,
        ...hints
      }).get(local.worktreeId)
    const pairedIdentity = getWorkspaceSpaceWorktreeIdentity(paired)
    expect(own({})).toBe(getWorkspaceSpaceWorktreeIdentity(local))
    expect(own({ hasCatalogRecord: (row) => row === paired })).toBe(pairedIdentity)
    expect(
      own({
        activeWorktreeId: local.worktreeId,
        activeExecutionHostId: box,
        hasCatalogRecord: (row) => row === local
      })
    ).toBe(pairedIdentity)
  })
})
