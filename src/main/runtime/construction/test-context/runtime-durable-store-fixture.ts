import { resolveHostId } from '../../../persistence/loading-store/workspace-sessions/session-host-partitions'
import {
  admitPaneToSession,
  withdrawPaneFromSession,
  type PaneLayoutChange,
  type TerminalPaneAdmission
} from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import type {
  CommandOf,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { withInMemorySessions } from './in-memory-session-store-fixture'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  clearReplacedPaneBinding,
  replacedPaneBindingState
} from '../../../persistence/loading-store/terminal-bindings/replaced-pane-binding'

type FakeSessions = {
  getWorkspaceSession?: (hostId?: string) => WorkspaceSessionState
  parts?: {
    sessionSnapshots?: {
      setWorkspaceSession?: (session: WorkspaceSessionState, hostId?: string) => void
    }
  }
}

/** Keep runtime fakes on the same reserved, durable-before-ack contract as Store. */
export function withDurableRuntimeStore<T extends object>(fakeStore: T) {
  const store = withInMemorySessions(fakeStore)
  return Object.assign(store, {
    parts: {
      ...store.parts,
      ptyBindings: {
        ...store.parts.ptyBindings,
        /** The Store's binding-only retirement, over the fake's own session accessors. */
        retirePtyBinding(
          binding: { worktreeId: string; tabId: string; leafId: string; ptyId: string },
          hostId?: string | null,
          fence?: { incarnationId: string | undefined }
        ): Promise<boolean> {
          return store.runDurableMutation(() => {
            const resolved = resolveHostId(hostId)
            const session = store.getWorkspaceSession(resolved)
            const state = replacedPaneBindingState(session, binding)
            if (state === 'unbound') {
              return { value: true, persist: 'if-dirty' }
            }
            if (
              state === 'taken' ||
              (fence &&
                session.terminalPtyIncarnationsByPaneKey?.[`${binding.tabId}:${binding.leafId}`] !==
                  fence.incarnationId)
            ) {
              return { value: false, persist: false }
            }
            store.parts.sessionSnapshots.setWorkspaceSession(
              clearReplacedPaneBinding(session, { ...binding, parentTabId: binding.tabId }),
              resolved
            )
            return { value: true }
          })
        }
      }
    }
  })
}

/** Gives a runtime fake the Store's pane admission, over the fake's own session accessors. */
export function withRuntimePaneAdmission<
  T extends FakeSessions & { parts: { ptyBindings: object } }
>(store: T) {
  const commit = <V>(
    hostId: string | undefined,
    change: (session: WorkspaceSessionState) => PaneLayoutChange<V>
  ): V => {
    const resolved = resolveHostId(hostId)
    const { value, session } = change(store.getWorkspaceSession!(resolved))
    if (session) {
      store.parts!.sessionSnapshots!.setWorkspaceSession!(session, resolved)
    }
    return value
  }
  Object.assign(store.parts.ptyBindings, {
    admitTerminalPane: async (admission: TerminalPaneAdmission, hostId?: string) =>
      commit(hostId, (session) => admitPaneToSession(resolveHostId(hostId), session, admission)),
    withdrawTerminalPane: async (
      pane: CommandOf<'closePane'>,
      hostId?: string,
      stillStarting?: () => boolean
    ): Promise<LayoutRefusalCode | 'bound' | 'starting' | null> =>
      commit(hostId, (session) =>
        stillStarting && session.terminalLayoutsByTabId?.[pane.tabId]?.ptyIdsByLeafId?.[pane.leafId]
          ? { value: 'bound' as const, session: null }
          : stillStarting?.()
            ? { value: 'starting' as const, session: null }
            : withdrawPaneFromSession(resolveHostId(hostId), session, pane)
      )
  })
  return store
}
