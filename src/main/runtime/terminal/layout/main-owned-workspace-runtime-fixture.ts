// Windowless main-owned layout fixture: apply in memory through a queued durable write and notify writes so terminal listings refresh.
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { TerminalPaneLayoutNode } from '../../../../shared/workspace-layout/terminal-tab-types'
import type {
  CommandOf,
  LayoutCommand,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import { resolveHostId } from '../../../persistence/loading-store/workspace-sessions/session-host-partitions'
import {
  withDurableRuntimeStore,
  withRuntimePaneAdmission
} from '../../construction/test-context/runtime-durable-store-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { teammateTabListKey } from '../../../bots/team-share/teammate-rules'
import { listSleepWorkspaceId } from '../stop/worktree-terminal-sleep-key'

export const REPO = {
  id: 'repo-1',
  path: '/workspace',
  displayName: 'repo',
  badgeColor: 'blue',
  addedAt: 1
}
export const WORKTREE_ID = 'repo-1::/workspace'
export const TAB_ID = 'tab-1'
export const LEAF_A = '11111111-1111-4111-8111-111111111111'
export const LEAF_B = '22222222-2222-4222-8222-222222222222'
export const PTY_A = 'pty-a'
export const PTY_B = 'pty-b'
export const PTY_C = 'pty-c'

type ExtraTab = { id: string; ptyId: string; leafId: string; isPinned?: boolean }

function session(
  split: boolean,
  pinned: boolean,
  extraTabs: readonly ExtraTab[] = []
): WorkspaceSessionState {
  const root: TerminalPaneLayoutNode = split
    ? {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', leafId: LEAF_A },
        second: { type: 'leaf', leafId: LEAF_B }
      }
    : { type: 'leaf', leafId: LEAF_A }
  const extraRows = extraTabs.map((tab, index) => ({
    id: tab.id,
    ptyId: tab.ptyId,
    worktreeId: WORKTREE_ID,
    title: `Terminal ${index + 2}`,
    customTitle: null,
    color: null,
    sortOrder: index + 1,
    createdAt: 1,
    ...(tab.isPinned ? { isPinned: true } : {})
  }))
  const extraLayouts = Object.fromEntries(
    extraTabs.map((tab) => [
      tab.id,
      {
        root: { type: 'leaf', leafId: tab.leafId } as TerminalPaneLayoutNode,
        activeLeafId: tab.leafId,
        expandedLeafId: null,
        ptyIdsByLeafId: { [tab.leafId]: tab.ptyId }
      }
    ])
  )
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKTREE_ID]: [
        {
          id: TAB_ID,
          ptyId: PTY_A,
          worktreeId: WORKTREE_ID,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          ...(pinned ? { isPinned: true } : {})
        },
        ...extraRows
      ]
    },
    terminalLayoutsByTabId: {
      [TAB_ID]: {
        root,
        activeLeafId: LEAF_A,
        expandedLeafId: null,
        ptyIdsByLeafId: split ? { [LEAF_A]: PTY_A, [LEAF_B]: PTY_B } : { [LEAF_A]: PTY_A }
      },
      ...extraLayouts
    }
  }
}

export async function setupMainOwnedWorkspace(
  opts: {
    split?: boolean
    pinned?: boolean
    extraTabs?: readonly ExtraTab[]
    // A teammate's own workspace in a shared agent's Home: tab rows live in the teammates'
    // partition under `person:`, not beside the host list's rows.
    teammateList?: boolean
  } = {}
) {
  const listWorkspaceId = opts.teammateList
    ? listSleepWorkspaceId(
        WORKTREE_ID,
        teammateTabListKey({ botId: 'bot-1', accountId: 'account-1' })
      )
    : WORKTREE_ID
  let current = session(opts.split === true, opts.pinned === true, opts.extraTabs)
  const partitions: Record<string, WorkspaceSessionState> = { local: current }
  const written = new Set<(hostId: string | null) => void>()
  const write = (next: WorkspaceSessionState, hostId: string = 'local'): void => {
    partitions[hostId] = next
    if (hostId === 'local') {
      current = next
    }
    for (const listener of written) {
      listener(hostId)
    }
  }
  if (opts.teammateList) {
    const teammate = session(false, opts.pinned === true)
    partitions[TEAMMATE_HOMES_SESSION_PARTITION] = {
      ...teammate,
      tabsByWorktree: { [listWorkspaceId]: teammate.tabsByWorktree[WORKTREE_ID]! }
    }
  }
  const store = withDurableRuntimeStore(
    withRuntimePaneAdmission({
      getRepos: () => [REPO],
      getRepo: (id: string) => (id === REPO.id ? REPO : undefined),
      getWorkspaceSession: (hostId?: string) =>
        partitions[hostId ?? 'local'] ?? getDefaultWorkspaceSession(),
      getWorkspaceSessionHostIds: () => ['local'],
      getAllWorkspaceSessionPartitionIds: () => Object.keys(partitions),
      onWorkspaceSessionWritten: (listener: (hostId: string | null) => void) => {
        written.add(listener)
        return () => written.delete(listener)
      },
      setWorkspaceSession: (next: WorkspaceSessionState, hostId?: string) =>
        write(next, hostId ?? 'local'),
      // Queued behind earlier writes, as the Store's durable mutations are.
      applyLayoutCommand: (command: LayoutCommand, hostIds: readonly string[] = []) =>
        store.runDurableMutation(() => {
          const change = applyCommandToSession(resolveHostId(hostIds[0]), current, command)
          if (change.session) {
            write(change.session)
          }
          return { value: change.value, persist: false }
        }),
      applyTabRenames: (batches: { hostId: string; renames: CommandOf<'renameTab'>[] }[]) =>
        store.runDurableMutation(() => {
          const refused: { rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[] = []
          for (const { hostId, renames } of batches) {
            for (const rename of renames) {
              const change = applyCommandToSession(resolveHostId(hostId), current, rename)
              if (change.session) {
                write(change.session)
              } else if (!change.value.ok) {
                refused.push({ rename, code: change.value.code })
              }
            }
          }
          return { value: refused, persist: false }
        }),
      getSettings: () => ({}),
      persistPtyBinding: () => true,
      flushOrThrow: () => undefined
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method a close, rename and sleep reach.
  const runtime = new OrcaRuntimeService(store as never)
  const stopped: string[] = []
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId: string) => {
      stopped.push(ptyId)
      return true
    },
    getForegroundProcess: async () => null
  })
  await runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  const registrations: { ptyId: string; tabId: string; leafId: string }[] = []
  const ptyIds = opts.split ? [PTY_A, PTY_B] : [PTY_A]
  for (const [index, ptyId] of ptyIds.entries()) {
    registrations.push({ ptyId, tabId: TAB_ID, leafId: index === 0 ? LEAF_A : LEAF_B })
  }
  for (const tab of opts.extraTabs ?? []) {
    registrations.push({ ptyId: tab.ptyId, tabId: tab.id, leafId: tab.leafId })
  }
  for (const { ptyId, tabId, leafId } of registrations) {
    runtime.registerPty(ptyId, WORKTREE_ID, null, { tabId, leafId })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both members are declared on OrcaRuntimeService's inheritance chain.
  const internals = runtime as unknown as {
    issuePtyHandle: (pty: unknown) => string
    ptysById: Map<string, { title?: string | null; titleUpdatedAt?: number }>
  }
  const handleOf = (ptyId: string): string =>
    internals.issuePtyHandle(internals.ptysById.get(ptyId))
  // What a user's pin edit writes: the tab's row in the partition that lists it.
  const pinTab = (tabId: string, isPinned: boolean): void => {
    const hostId = opts.teammateList ? TEAMMATE_HOMES_SESSION_PARTITION : 'local'
    const currentPartition = partitions[hostId]
    if (!currentPartition) {
      return
    }
    write(
      {
        ...currentPartition,
        tabsByWorktree: {
          ...currentPartition.tabsByWorktree,
          [listWorkspaceId]: (currentPartition.tabsByWorktree[listWorkspaceId] ?? []).map((tab) =>
            tab.id === tabId ? { ...tab, isPinned } : tab
          )
        }
      },
      hostId
    )
  }
  let frames = 0
  runtime.subscribeWorkspaceLayouts(() => {
    frames += 1
  })
  return {
    runtime,
    stopped,
    frames: () => frames,
    handleOf,
    ptyRecord: (ptyId: string) => internals.ptysById.get(ptyId),
    dropPtyRecord: (ptyId: string) => internals.ptysById.delete(ptyId),
    pinTab,
    session: () => current,
    partition: (hostId: string) => partitions[hostId],
    teammateListWorkspaceId: opts.teammateList ? listWorkspaceId : null
  }
}
