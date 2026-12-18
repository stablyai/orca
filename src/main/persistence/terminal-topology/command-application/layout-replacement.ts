import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type {
  LayoutApplyOutcome,
  LayoutCommand
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { ptyBindingGenerationOf } from '../../loading-store/terminal-bindings/pty-binding-generations'
import type { StoreRuntimeState } from '../../loading-store/store-runtime-state'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { LayoutLiveContext } from '../pane-admission/terminal-pane-admission'

export type LayoutStop = (
  ids: readonly string[],
  current?: () => boolean
) => boolean | Promise<boolean>

// A validated replacement first returns a no-write refusal. Stop outside the mutation, then apply against fresh state.
export function layoutReplacement(
  command: LayoutCommand,
  stop: LayoutStop | undefined,
  runtime: Pick<StoreRuntimeState, 'ptyBindingGenerations'>,
  host: WorkspaceSessionPartitionId,
  session: () => WorkspaceSessionState,
  live?: LayoutLiveContext
) {
  if (!stop || (command.type !== 'restartPane' && command.type !== 'startPane')) {
    return undefined
  }
  const { paneKey, workspace } = command
  const pane = parsePaneKey(paneKey)
  let pending: { id: string; current: () => boolean } | undefined
  const refused = { ok: false, code: 'pane_already_bound' } as const
  return {
    retiresBinding: (key: string, id: string) =>
      pending ? key === paneKey && pending.id === id : live?.retiresBinding?.(key, id) === true,
    admit(ids: readonly string[]) {
      const id = ids[0]
      if (!pane || !id || ids.length !== 1) {
        return false
      }
      if (pending) {
        return id === pending.id && pending.current()
      }
      const { tabId, leafId } = pane
      const generation = ptyBindingGenerationOf(runtime, host, leafId)
      const incarnation = session().terminalPtyIncarnationsByPaneKey?.[paneKey]
      pending = {
        id,
        current: () => {
          const saved = session()
          const tab = saved.tabsByWorktree[workspace]?.find((row) => row.id === tabId)
          const layout = saved.terminalLayoutsByTabId[tabId]
          return (
            !!tab &&
            (layout ? layout.ptyIdsByLeafId?.[leafId] : tab.ptyId) === id &&
            saved.terminalPtyIncarnationsByPaneKey?.[paneKey] === incarnation &&
            ptyBindingGenerationOf(runtime, host, leafId) === generation
          )
        }
      }
      return false
    },
    current: () => !pending || pending.current(),
    async apply(write: () => Promise<LayoutApplyOutcome>): Promise<LayoutApplyOutcome> {
      const outcome = await write()
      if (!pending) {
        return outcome
      }
      const { id, current } = pending
      if (!current() || !(await stop([id], current))) {
        return refused
      }
      return write()
    }
  }
}
