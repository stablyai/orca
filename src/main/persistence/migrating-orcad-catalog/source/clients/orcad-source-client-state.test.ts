import { describe, expect, it } from 'vitest'
import { collectOrcadMigrationSourceClientState } from './orcad-source-client-state'

const WT = 'folder:bot-home-1'
const TAB_A = 'agent-session:chat-a'
const TAB_B = 'agent-session:chat-b'
const TAB_C = 'agent-session:chat-c'

function entry(tabId: string, extra: Record<string, unknown>) {
  return {
    activeTabId: tabId,
    activeGroupId: 'g1',
    activeTabIdByGroupId: { g1: tabId },
    ...extra
  }
}

describe('collectOrcadMigrationSourceClientState mobile selection metadata', () => {
  it('preserves selectedAt and selectedAtReplaced only when activeTabId survives export', () => {
    const exported = collectOrcadMigrationSourceClientState(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal persisted state for collectOrcadMigrationSourceClientState.
      {
        repos: [],
        sshTargets: [],
        ui: {},
        workspaceSession: {},
        mobileClientTabSelectionsByDeviceId: {
          'phone-eligible': { [WT]: entry(TAB_A, { selectedAt: 5000 }) },
          'phone-replaced': { [WT]: entry(TAB_B, { selectedAt: 6000, selectedAtReplaced: true }) },
          'phone-dropped': { [WT]: entry(TAB_C, { selectedAt: 4000, selectedAtReplaced: true }) }
        }
      } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal ssh-relay source owning bot-home-1.
      { kind: 'ssh-relay', sshTargetId: 't1', sshTargetGeneration: 1 } as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal catalog owning folder workspace bot-home-1.
      { repositories: [], worktrees: [], folderWorkspaces: [{ id: 'bot-home-1' }] } as never,
      undefined,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: collectEligibleSessionIdentity only reads tabsByWorktree and tabGroups.
      {
        tabsByWorktree: { [WT]: [{ id: TAB_A }, { id: TAB_B }] },
        tabGroups: { [WT]: [{ id: 'g1' }] }
      } as never
    ).payload?.mobileClientTabSelectionsByDeviceId

    expect(exported?.['phone-eligible']?.[WT]).toMatchObject({
      activeTabId: TAB_A,
      selectedAt: 5000
    })
    expect(exported?.['phone-eligible']?.[WT]?.selectedAtReplaced).toBeUndefined()
    expect(exported?.['phone-replaced']?.[WT]).toMatchObject({
      activeTabId: TAB_B,
      selectedAt: 6000,
      selectedAtReplaced: true
    })
    expect(exported?.['phone-dropped']?.[WT]).toMatchObject({
      activeTabId: null,
      activeGroupId: 'g1'
    })
    expect(exported?.['phone-dropped']?.[WT]?.selectedAt).toBeUndefined()
    expect(exported?.['phone-dropped']?.[WT]?.selectedAtReplaced).toBeUndefined()
  })
})
