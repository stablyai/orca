import {
  LocalPtyProviderChangedError,
  settledDaemonRestart
} from '../../../daemon/providers/lifecycle/daemon-restart-state'
import { isHostStoppingOrShuttingDown } from '../../../host/host-shutdown-state'
import { LocalPtyHostShuttingDownError } from '../provider/local-startup-promises'
import { PaneOwnerContentionError } from '../../../providers/pty/pane-owner-contention-error'
import {
  isDaemonEndpointGoneError,
  SessionNotFoundError,
  TerminalHostGoneError,
  TerminalSessionOwnerUnverifiedError
} from '../../../daemon/protocol/daemon-errors'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { keepAbsentPaneBindingForSwap, releaseAbsentPaneOwner } from './absent-pane-owner'
import { excludeReplacedPaneOwner } from './replaced-pane-owner'
import type { DaemonProvider } from '../../../daemon/providers/lifecycle/daemon-provider-routing'
import { getDaemonProvider } from '../../../daemon/providers/lifecycle/daemon-provider-state'
import { adoptUnaskedOlderDaemons } from '../../../daemon/providers/lifecycle/daemon-unasked-rescan'
import { mayUnaskedDaemonOwnMissedPane } from '../../../pty/pane/unasked-daemon-pane-owner'
import { PANE_NOT_LIVE_ERROR } from '../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import { getSilentDaemon } from '../../../daemon/launch/silent-daemon'
import {
  PANE_OWNER_SILENT_DAEMON_ERROR,
  PANE_OWNER_UNASKED_DAEMON_ERROR
} from '../../../../shared/terminal/pty/lifecycle/pane-owner-unasked-daemon'
import type { StablePaneOwner, StablePaneSpawnContext } from './stable-owner'
import { TerminalKilledError } from '../../../daemon/providers/adapter/daemon-pty-lifecycle-errors'

/**
 * Main's restart stops the pane's terminal, then starts the pane before that exit lands; the killed
 * terminal is gone, not a live owner to attach.
 */
function stoppedBeforeItsExit(error: unknown): boolean {
  return error instanceof TerminalKilledError
}

type StablePaneAttachAttempt =
  | { attached: { result: PtySpawnResult; owner: StablePaneOwner } }
  | { absent: true }
  | { lostTo: StablePaneOwner | null }

function isSameStablePaneOwner(a: StablePaneOwner, b: StablePaneOwner): boolean {
  return (
    a.ptyId === b.ptyId &&
    a.runtimeIncarnationId === b.runtimeIncarnationId &&
    a.hasPersistedBinding === b.hasPersistedBinding &&
    a.persistedIncarnationId === b.persistedIncarnationId
  )
}

export async function attemptStablePaneAttach(
  args: StablePaneSpawnContext & { owner: StablePaneOwner }
): Promise<StablePaneAttachAttempt> {
  const { owner, provider, spawnOptions } = args
  let result: PtySpawnResult
  try {
    result = await provider.spawn({
      ...spawnOptions,
      sessionId: owner.ptyId,
      attachOnly: true,
      expectedIncarnationId: owner.runtimeIncarnationId ?? owner.persistedIncarnationId,
      expectedIncarnationIsAuthoritative: owner.runtimeIncarnationId !== undefined,
      isNewSession: undefined,
      command: undefined,
      commandDelivery: undefined,
      startupCommandDelivery: undefined,
      launchAgent: undefined,
      startupIngress: undefined,
      agentSessionEnsure: undefined,
      agentSessionCreateOperationId: undefined,
      onPtySpawnCommitted: undefined
    })
  } catch (error) {
    if (error instanceof TerminalSessionOwnerUnverifiedError) {
      throw new Error('terminal_pane_owner_unverified')
    }
    // Preserve endpoint-loss meaning before paired RPC strips socket code/syscall.
    if (isDaemonEndpointGoneError(error)) {
      throw new TerminalHostGoneError()
    }
    // Only typed absence from the owning registry authorizes retiring the process.
    if (!(error instanceof SessionNotFoundError || stoppedBeforeItsExit(error))) {
      throw error
    }
    // Adapters answer only for their own generations; one no adapter asked may still run this pane.
    const unaskedMayOwn =
      error instanceof SessionNotFoundError &&
      !args.attachOnlyView &&
      (await mayUnaskedDaemonOwnMissedPane(provider))
    const ownerBeforeRetire = args.resolveOwner?.()
    if (ownerBeforeRetire && !isSameStablePaneOwner(ownerBeforeRetire, owner)) {
      return { lostTo: ownerBeforeRetire }
    }
    if (args.attachOnlyView) {
      // Main-started views reuse the bound ID and its terminal history.
      throw new Error(PANE_NOT_LIVE_ERROR)
    }
    // Hold rather than start a second copy; a vanished owner keeps its existing outcome.
    if (unaskedMayOwn && ownerBeforeRetire !== null) {
      throw new Error(
        getSilentDaemon() ? PANE_OWNER_SILENT_DAEMON_ERROR : PANE_OWNER_UNASKED_DAEMON_ERROR
      )
    }
    // The adoption holds the pane's reservation, so its fresh bind can swap the dead binding.
    const kept = args.keepAbsentBinding ? keepAbsentPaneBindingForSwap(args, owner) : null
    if (kept) {
      args.keepAbsentBinding?.(kept)
    } else if (!(await releaseAbsentPaneOwner(args, owner))) {
      return { lostTo: args.resolveOwner?.() ?? null }
    }
    const ownerAfterRetire = excludeReplacedPaneOwner(args.resolveOwner?.() ?? null, kept)
    return ownerAfterRetire ? { lostTo: ownerAfterRetire } : { absent: true }
  }
  if (
    result.id !== owner.ptyId ||
    result.isReattach !== true ||
    (owner.runtimeIncarnationId !== undefined &&
      result.incarnationId !== owner.runtimeIncarnationId) ||
    (result.incarnationId === undefined && owner.incarnationId !== undefined)
  ) {
    throw new Error('terminal_pane_owner_changed')
  }
  return { attached: { result, owner } }
}

/** Whether an attach held for an unasked daemon can now ask more daemons than it did. */
async function canAskMoreDaemons(error: unknown, asked: DaemonProvider | null): Promise<boolean> {
  if (!(error instanceof Error)) {
    return false
  }
  // Another pane's rescan or a late start may have landed while this attach asked the older provider.
  const replaced = getDaemonProvider() !== asked
  if (error.message === PANE_OWNER_SILENT_DAEMON_ERROR) {
    return replaced
  }
  return (
    error.message === PANE_OWNER_UNASKED_DAEMON_ERROR &&
    (replaced || (await adoptUnaskedOlderDaemons()))
  )
}

export async function reconcilePaneOwner<T>(args: {
  owner: StablePaneOwner | null
  resolveOwner: () => StablePaneOwner | null
  attach: (owner: StablePaneOwner) => Promise<T | null>
  fresh: () => Promise<T>
  signal?: AbortSignal
  losses?: number
}): Promise<T> {
  let owner = args.owner
  let losses = args.losses ?? 0
  let retriedAttach = false
  for (;;) {
    const asked = getDaemonProvider()
    try {
      if (owner) {
        const attached = await args.attach(owner)
        if (attached !== null) {
          return attached
        }
        owner = null
      }
      return await args.fresh()
    } catch (error) {
      // Pre-RPC refusals can retry under the same reservation. Fresh starts retry in runPtySpawn.
      if (
        owner &&
        !retriedAttach &&
        (error instanceof LocalPtyProviderChangedError || (await canAskMoreDaemons(error, asked)))
      ) {
        retriedAttach = true
        await settledDaemonRestart()
        if (args.signal?.aborted) {
          throw new Error('client_disconnected')
        }
        if (isHostStoppingOrShuttingDown()) {
          throw new LocalPtyHostShuttingDownError()
        }
        const current = args.resolveOwner()
        if (!current || !isSameStablePaneOwner(current, owner)) {
          throw new PaneOwnerContentionError()
        }
        owner = current
        continue
      }
      if (!(error instanceof PaneOwnerContentionError) || losses++ >= 1) {
        throw error
      }
      owner = args.resolveOwner()
      if (!owner) {
        throw error
      }
    }
  }
}
