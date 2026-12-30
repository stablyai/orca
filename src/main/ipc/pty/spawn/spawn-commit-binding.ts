import { personWorkspacePartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { Store } from '../../../persistence/loading-store/store'
import type { PersistPtyBindingArgs } from '../../../persistence/loading-store/terminal-bindings/pty-binding-persistence'
import { createTerminalSessionStateSaveFailureMessage } from '../../../../shared/workspace-session/terminal-session-state-save-failure'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { PaneOwnerContentionError } from '../../../providers/pty/pane-owner-contention-error'
import type { AbsentPaneBinding } from '../pane/pane-spawn-operation'
import { persistFreshPaneBinding } from '../pane/fresh-pane-binding'
import { swapReplacedPaneBinding } from '../pane/pane-owner-replacement'
import type { ReplacedPaneOwner } from '../pane/replaced-pane-owner'
import { discardUnpersistedPtySpawn } from '../pane/spawn-registration'

/** A lane's pane binding for its new process, saved before the spawn is acknowledged. */
export type PtySpawnPaneBinding = {
  store: Store
  binding: PersistPtyBindingArgs
  absentOwner?: AbsentPaneBinding
  /** What a refused bind throws; each lane's callers match on their own message. */
  refusal: 'terminal_pane_owner_changed' | 'terminal_split_source_not_found'
  failureLog: string
}

/** Saves the binding, or a swap over the replaced owner; a failed save discards the new process. */
export async function savePtySpawnPaneBinding(
  state: {
    result: PtySpawnResult
    provider: IPtyProvider
    replacedPaneOwner?: ReplacedPaneOwner | null
    deps: { runtime?: OrcaRuntimeService }
  },
  { store, binding, absentOwner, refusal, failureLog }: PtySpawnPaneBinding,
  connectionId: string | null | undefined
): Promise<void> {
  const replaced = state.replacedPaneOwner
  // The swap has always used `local` for host panes (SSH too); only a teammate's pane moves.
  const swapHostId = personWorkspacePartition(binding.worktreeId) ?? undefined
  try {
    const persisted = replaced
      ? await store.parts.ptyBindings.persistPtyBinding(
          swapReplacedPaneBinding(store, binding, replaced, swapHostId),
          swapHostId
        )
      : await persistFreshPaneBinding(store, binding, connectionId, absentOwner)
    if (persisted === false) {
      throw new Error(refusal)
    }
    if (replaced) {
      // The swap holds the live binding now: a later failure must not retire it under the same id.
      state.replacedPaneOwner = null
    }
  } catch (err) {
    console.error(failureLog, err)
    await discardUnpersistedPtySpawn(state.provider, state.result, state.deps.runtime)
    if (
      err instanceof PaneOwnerContentionError ||
      (err instanceof Error && err.message === refusal)
    ) {
      throw err
    }
    throw Object.assign(new Error(createTerminalSessionStateSaveFailureMessage(err)), {
      agentSessionOperationOutcome: 'unknown' as const
    })
  }
}
