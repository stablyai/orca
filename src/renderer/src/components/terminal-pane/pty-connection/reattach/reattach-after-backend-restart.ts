import { isTerminalWritePipelineCertifiedDead } from '@/lib/pane-manager/terminal-output/terminal-write-pipeline-health'
import { isBackendUnavailableError } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { resyncRendererPtyVisibilityClaims } from '../../pty-transport/delivery/pty-renderer-delivery-claims'
import { deliverPulledPtyModelRestoreMarkers } from '../../pty-transport/delivery/pty-model-restore-channel'
import type { InPlaceReattach } from '../../render-health/recovery/terminal-pane-recovery'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase, PtySizing } from '../pane-session-field-groups'
import { declareReattachPendingSerializer } from './reattach-pending-serializer'

type BackendRestartReattachSession = PaneSessionBase &
  Pick<PtySizing, 'forwardPtyResize'> &
  Pick<
    ConnectPanePtySession,
    | 'hiddenRestore'
    | 'isActiveSplitPane'
    | 'predictiveEcho'
    | 'reattachDeferral'
    | 'registerSideEffectFactConsumerForPty'
    | 'remotePtyIncarnationId'
    | 'rendererSequence'
    | 'runtimeEnvironmentId'
    | 'settlePaneSerializerAfterReplay'
    | 'shouldDeclareHiddenAtSpawn'
    | 'transportStreamGeneration'
  >

/** What a restarted backend needs to serve this mounted pane again; null when only a new view can. */
export function reattachAfterBackendRestart(
  session: BackendRestartReattachSession
): InPlaceReattach | null {
  const ptyId = session.transport.getPtyId()
  const shell = session.remotePtyIncarnationId
  if (
    session.disposed ||
    !ptyId ||
    !shell ||
    session.transport.isConnected?.() !== true ||
    isTerminalWritePipelineCertifiedDead(session.pane.terminal)
  ) {
    return null
  }
  return { ptyId, attach: () => attachInPlace(session, ptyId, shell) }
}

/** Resolves false when the pane needs a new view. */
async function attachInPlace(
  session: BackendRestartReattachSession,
  ptyId: string,
  shell: string
): Promise<boolean> {
  const { deps, pane, transport } = session
  const generation = session.transportStreamGeneration
  const isCurrent = (): boolean =>
    !session.disposed &&
    deps.paneTransportsRef.current.get(pane.id) === transport &&
    generation === session.transportStreamGeneration &&
    transport.getPtyId() === ptyId
  session.reattachDeferral.begin(generation)
  const serializer = declareReattachPendingSerializer(session, ptyId)
  let reply: Awaited<ReturnType<typeof window.api.pty.spawn>>
  try {
    // Attach-only: main refuses it rather than start a shell. It also finds setup terminals, which no saved layout lists.
    reply = await window.api.pty.spawn({
      cols: pane.terminal.cols,
      rows: pane.terminal.rows,
      worktreeId: deps.worktreeId,
      tabId: deps.tabId,
      leafId: pane.leafId,
      sessionId: ptyId,
      attachOnlyView: true,
      ...(session.shouldDeclareHiddenAtSpawn() ? { initiallyHidden: true } : {})
    })
  } catch (error) {
    void serializer.abandon(generation)
    // The next reconnect attaches again.
    return !isCurrent() || isBackendUnavailableError(error)
  }
  if (!isCurrent()) {
    void serializer.abandon(generation)
    return true
  }
  if (reply.id !== ptyId || reply.incarnationId !== shell) {
    void serializer.abandon(generation)
    return false
  }
  try {
    session.predictiveEcho?.reset()
    // Until this attach the backend may not have known which window holds the terminal, and ignored these.
    resyncRendererPtyVisibilityClaims(ptyId)
    if (deps.isVisibleRef.current && session.isActiveSplitPane?.()) {
      window.api.pty.setActiveRendererPty?.(ptyId, true)
    }
    session.registerSideEffectFactConsumerForPty(ptyId)
    session.forwardPtyResize(pane.terminal.cols, pane.terminal.rows, { claim: false })
    const nothingMissed =
      reply.snapshotSeq !== undefined &&
      !reply.earlyOutput &&
      reply.snapshotSeq === session.rendererSequence.seqFor(ptyId) &&
      !session.hiddenRestore.needed &&
      !session.hiddenRestore.inFlight
    if (!nothingMissed) {
      deliverPulledPtyModelRestoreMarkers([{ id: ptyId, reason: 'delivery-heal' }])
    }
    // After the marker, so held output waits behind the repaint.
    session.reattachDeferral.finish(true, generation)
  } catch {
    void serializer.abandon(generation)
    return !isCurrent()
  }
  void Promise.resolve(session.hiddenRestore.inFlight)
    .catch(() => {})
    .then(() => serializer.settle(true, reply))
    .catch(() => serializer.settle(false, reply))
  return true
}
