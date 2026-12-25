import { noteRequestWrite } from '../../../persistence/request-write-scope'
import type { DurableProfileStateMutation } from '../../../persistence/loading-store/store-runtime-state'
import { profileStateWriterFailureOutcome } from '../../../persistence/profile-state/writer/profile-state-writer-errors'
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
export function withDurableRuntimeStore<
  T extends {
    flushOrThrow?: () => void
    flushPendingOrThrowAsync?: (options?: { drainToStableGeneration?: boolean }) => Promise<void>
  }
>(store: T) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fakes carry only the parts their test reaches.
  const fake = store as { parts?: Record<string, object | undefined> }
  let pending = Promise.resolve()
  const durable = Object.assign(store, {
    runDurableMutation<Value>(mutate: () => DurableProfileStateMutation<Value>): Promise<Value> {
      const write = pending.then(async () => {
        const mutation = mutate()
        if (mutation.persist === false) {
          return mutation.value
        }
        try {
          if (store.flushPendingOrThrowAsync) {
            await store.flushPendingOrThrowAsync({ drainToStableGeneration: false })
          } else {
            store.flushOrThrow?.()
          }
        } catch (error) {
          if (profileStateWriterFailureOutcome(error) !== 'indeterminate') {
            mutation.rollback?.()
          }
          throw error
        }
        return mutation.value
      })
      pending = write.then(
        () => {},
        () => {}
      )
      // As the Store's: the request that queued it waits for it.
      noteRequestWrite(write)
      return write
    },
    parts: {
      ...fake.parts,
      ptyBindings: {
        ...fake.parts?.ptyBindings,
        /** The Store's binding-only retirement, over the fake's own session accessors. */
        retirePtyBinding(
          binding: { worktreeId: string; tabId: string; leafId: string; ptyId: string },
          hostId?: string | null,
          fence?: { incarnationId: string | undefined }
        ): Promise<boolean> {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fakes that reach retirement are Store-shaped sessions; the accessors are optional and checked before use.
          const sessions = store as FakeSessions
          return durable.runDurableMutation(() => {
            const resolved = resolveHostId(hostId)
            const session = sessions.getWorkspaceSession?.(resolved)
            if (!session) {
              return { value: true, persist: 'if-dirty' }
            }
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
            sessions.parts?.sessionSnapshots?.setWorkspaceSession?.(
              clearReplacedPaneBinding(session, { ...binding, parentTabId: binding.tabId }),
              resolved
            )
            return { value: true }
          })
        }
      },
      sessionSnapshots: {
        ...fake.parts?.sessionSnapshots,
        /** The Store's exit retirement, over the fake's own session accessors. */
        retireTerminalSurfaceRows(
          retire: (current: WorkspaceSessionState) => WorkspaceSessionState,
          _written: unknown,
          hostId?: string | null
        ): boolean {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fakes that reach retirement are Store-shaped sessions; the accessors are checked before use.
          const sessions = store as FakeSessions
          const resolved = resolveHostId(hostId)
          const current = sessions.getWorkspaceSession?.(resolved)
          const next = current && retire(current)
          if (!current || !next || next === current) {
            return false
          }
          if (!sessions.parts?.sessionSnapshots?.setWorkspaceSession) {
            throw new Error('runtime test store has no setWorkspaceSession for exit retirement')
          }
          sessions.parts.sessionSnapshots.setWorkspaceSession(next, resolved)
          return true
        }
      }
    }
  })
  return durable
}

/** Gives a runtime fake the Store's pane admission, over the fake's own session accessors. */
export function withRuntimePaneAdmission<
  T extends FakeSessions & Pick<Required<FakeSessions>, 'parts'>
>(store: T) {
  const commit = <V>(
    hostId: string | undefined,
    change: (session: WorkspaceSessionState) => PaneLayoutChange<V>
  ): V => {
    const resolved = resolveHostId(hostId)
    const { value, session } = change(store.getWorkspaceSession!(resolved))
    if (session) {
      store.parts.sessionSnapshots!.setWorkspaceSession!(session, resolved)
    }
    return value
  }
  Object.assign(store.parts.sessionSnapshots!, {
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
