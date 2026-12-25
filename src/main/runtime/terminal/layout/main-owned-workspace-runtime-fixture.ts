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
import type { LayoutCommandRunOptions } from './runtime-layout-apply'
import {
  withDurableRuntimeStore,
  withRuntimePaneAdmission
} from '../../construction/test-context/runtime-durable-store-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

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

export function mainOwnedWorkspaceSession(split: boolean, pinned = false): WorkspaceSessionState {
  const root: TerminalPaneLayoutNode = split
    ? {
        type: 'split',
        direction: 'vertical',
        first: { type: 'leaf', leafId: LEAF_A },
        second: { type: 'leaf', leafId: LEAF_B }
      }
    : { type: 'leaf', leafId: LEAF_A }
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
        }
      ]
    },
    terminalLayoutsByTabId: {
      [TAB_ID]: {
        root,
        activeLeafId: LEAF_A,
        expandedLeafId: null,
        ptyIdsByLeafId: split ? { [LEAF_A]: PTY_A, [LEAF_B]: PTY_B } : { [LEAF_A]: PTY_A }
      }
    }
  }
}

export async function setupMainOwnedWorkspace(
  opts: {
    split?: boolean
    pinned?: boolean
    mobileAutoRestoreFitMs?: number
    canRecoverPersistentLocalPtys?: () => boolean
    awaitLocalPtyProviderStartup?: () => Promise<void>
  } = {}
) {
  let mobileAutoRestoreFitMs = opts.mobileAutoRestoreFitMs ?? null
  let current = mainOwnedWorkspaceSession(opts.split === true, opts.pinned === true)
  const written = new Set<(hostId: string | null) => void>()
  const write = (next: WorkspaceSessionState): void => {
    current = next
    for (const listener of written) {
      listener('local')
    }
  }
  const store = withDurableRuntimeStore(
    withRuntimePaneAdmission({
      getRepos: () => [REPO],
      getProjectGroups: () => [],
      getRepo: (id: string) => (id === REPO.id ? REPO : undefined),
      getWorkspaceSession: () => current,
      getWorkspaceSessionHostIds: () => ['local'],
      getAllWorkspaceSessionPartitionIds: () => ['local'],
      onWorkspaceSessionWritten: (listener: (hostId: string | null) => void) => {
        written.add(listener)
        return () => written.delete(listener)
      },
      parts: {
        sessionSnapshots: { setWorkspaceSession: (next: WorkspaceSessionState) => write(next) },
        ptyBindings: { persistPtyBinding: () => true },
        layoutCommands: {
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
            })
        }
      },
      // Queued behind earlier writes, as the Store's durable mutations are.
      applyLayoutCommand: (
        command: LayoutCommand,
        hostIds: readonly string[] = [],
        run: LayoutCommandRunOptions = {}
      ) =>
        store
          .runDurableMutation(() => {
            const live = { ...run.live, visibility: run.visibility }
            const change = applyCommandToSession(
              resolveHostId(hostIds[0]),
              current,
              command,
              undefined,
              live
            )
            if (change.session) {
              if (
                change.value.ok &&
                run.onApplied?.(
                  change.value.result,
                  change.model?.workspaces[command.workspace]
                ) === false
              ) {
                const vetoed: typeof change = {
                  ...change,
                  value: { ok: false, code: 'group_set_changed' },
                  session: null
                }
                return { value: vetoed, persist: false }
              }
              write(change.session)
            }
            return { value: change, persist: false }
          })
          .then((change) => {
            if (change.value.ok && change.effects) {
              run.onEffects?.(change.effects, change.value.result)
            }
            return change.value
          }),
      getSettings: () => ({ mobileAutoRestoreFitMs }),
      updateSettings: (updates: { mobileAutoRestoreFitMs?: number | null }) => {
        if (updates.mobileAutoRestoreFitMs !== undefined) {
          mobileAutoRestoreFitMs = updates.mobileAutoRestoreFitMs
        }
      },
      flushOrThrow: () => undefined
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake carries every store method a close, rename and sleep reach.
  const runtime = new OrcaRuntimeService(
    store as never,
    undefined,
    opts.canRecoverPersistentLocalPtys
      ? { canRecoverPersistentLocalPtys: opts.canRecoverPersistentLocalPtys }
      : undefined
  )
  if (opts.awaitLocalPtyProviderStartup) {
    runtime.setLocalPtyProviderStartupAwaiter(opts.awaitLocalPtyProviderStartup)
  }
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
  const ptyIds = opts.split ? [PTY_A, PTY_B] : [PTY_A]
  for (const [index, ptyId] of ptyIds.entries()) {
    const leafId = index === 0 ? LEAF_A : LEAF_B
    runtime.registerPty(ptyId, WORKTREE_ID, null, { tabId: TAB_ID, leafId })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both members are declared on OrcaRuntimeService's inheritance chain.
  const internals = runtime as unknown as {
    issuePtyHandle: (pty: unknown) => string
    ptysById: Map<string, { title?: string | null; titleUpdatedAt?: number }>
  }
  const handleOf = (ptyId: string): string =>
    internals.issuePtyHandle(internals.ptysById.get(ptyId))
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
    session: () => current,
    setSession: write,
    /** Binds a pane in the layout as the real spawn does, before its terminal registers. */
    bindPane: (tabId: string, leafId: string, ptyId: string) => {
      const layout = current.terminalLayoutsByTabId[tabId]!
      write({
        ...current,
        terminalLayoutsByTabId: {
          ...current.terminalLayoutsByTabId,
          [tabId]: { ...layout, ptyIdsByLeafId: { [leafId]: ptyId } }
        }
      })
    }
  }
}
