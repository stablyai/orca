import type { TerminalOscLinkRange } from '../../../../../src/shared/terminal/links/terminal-osc-link-ranges'
import type { MobileTerminalDiagnostics } from '../mobile-terminal-diagnostics'
import type { TerminalForegroundRecoveryCoordinator } from '../../webview/terminal-foreground-recovery'
import type { TerminalWebViewHandle } from '../../webview/terminal-webview-contract'
import type { TerminalFrame } from '../../webview/terminal-webview-messages'
import type {
  createTerminalStreamResumeCursor,
  TerminalResumeState
} from './terminal-stream-resume'

export type TerminalStreamResumeCursor = ReturnType<typeof createTerminalStreamResumeCursor>

export function handleTerminalStreamSubscribedEvent(args: {
  handle: string
  seq: number
  data: Record<string, unknown>
  resume: TerminalStreamResumeCursor
  terminalResume: TerminalResumeState
  recoveryCoordinator?: TerminalForegroundRecoveryCoordinator
  initializedHandles: Set<string>
  adoptDisplayMode: (mode: unknown) => void
  markNativeChatInputLeaseReady: (handle: string) => void
  getTerminalRef: (handle: string) => TerminalWebViewHandle | undefined
  scheduleDelayedAction: (fn: () => void, ms: number) => void
  unsubscribeTerminal: (handle: string) => void
  subscribeToTerminal: (handle: string) => void
  isStreamCurrent: () => boolean
  onSnapshotStreamId: (streamId: unknown) => void
}): void {
  const {
    adoptDisplayMode,
    data,
    getTerminalRef,
    handle,
    initializedHandles,
    isStreamCurrent,
    markNativeChatInputLeaseReady,
    onSnapshotStreamId,
    recoveryCoordinator,
    resume,
    scheduleDelayedAction,
    seq,
    subscribeToTerminal,
    terminalResume,
    unsubscribeTerminal
  } = args

  recoveryCoordinator?.bindStream(handle, seq, data.streamId)
  if (resume.subscribed(data)) {
    if (recoveryCoordinator?.requiresReplayEnd(handle) && data.replayEnd !== true) {
      recoveryCoordinator.escalateToFullSnapshot(handle, terminalResume)
      markNativeChatInputLeaseReady(handle)
      scheduleDelayedAction(() => {
        if (!isStreamCurrent()) {
          return
        }
        unsubscribeTerminal(handle)
        subscribeToTerminal(handle)
      }, 0)
      return
    }
    initializedHandles.add(handle)
    onSnapshotStreamId(data.streamId)
    adoptDisplayMode(data.displayMode)
    if (data.replayEnd !== true) {
      const legacyTerminal = getTerminalRef(handle)
      if (legacyTerminal?.flushWriteFence) {
        legacyTerminal.flushWriteFence((status) => {
          if (status === 'committed' && isStreamCurrent()) {
            resume.legacyResumeSettled(data.streamId)
          }
        })
      } else {
        resume.legacyResumeSettled(data.streamId)
      }
    }
  }
  markNativeChatInputLeaseReady(handle)
}

export function applyTerminalSnapshotWithGenerationCommit(args: {
  handle: string
  seq: number
  streamId: unknown
  cols: number
  rows: number
  initialData: string
  preserveScroll: boolean
  oscLinks?: TerminalOscLinkRange[]
  kittyFlags?: unknown
  frame: TerminalFrame | null
  ref: TerminalWebViewHandle
  resume: TerminalStreamResumeCursor
  recoveryCoordinator?: TerminalForegroundRecoveryCoordinator
  diagnostics: MobileTerminalDiagnostics
  connState?: string | null
  isStreamCurrent: () => boolean
  onCommitted?: () => void
  onAborted?: () => void
}): number {
  const {
    cols,
    connState,
    diagnostics,
    frame,
    handle,
    initialData,
    isStreamCurrent,
    kittyFlags,
    onAborted,
    onCommitted,
    oscLinks,
    preserveScroll,
    recoveryCoordinator,
    ref,
    resume,
    rows,
    seq,
    streamId
  } = args

  let assignedGeneration = 0
  let syncSettled: boolean | null = null

  const settleCommit = (committed: boolean, generation: number) => {
    if (!isStreamCurrent()) {
      return
    }
    if (!committed) {
      resume.abortStagedSnapshot(streamId, generation)
      onAborted?.()
      return
    }
    if (resume.snapshotApplied(streamId, generation)) {
      const completedRecovery = recoveryCoordinator?.confirmSnapshotCommitted(
        handle,
        streamId,
        generation
      )
      diagnostics.snapshotCommitted(handle, seq, generation, connState)
      if (completedRecovery) {
        diagnostics.foregroundRecovery({
          handle,
          connState: connState ?? 'connected',
          bufferMode: 'full-snapshot',
          outcomeBefore: 'pending-commit',
          outcomeAfter: 'snapshot-committed',
          generation
        })
      }
      onCommitted?.()
    }
  }

  const returned = ref.init({
    cols,
    rows,
    initialData,
    preserveScroll,
    oscLinks,
    kittyFlags,
    frame,
    onCommitted: (committed, generation) => {
      if (assignedGeneration === 0) {
        assignedGeneration = generation
        syncSettled = committed
        return
      }
      settleCommit(committed, generation)
    }
  })

  if (typeof returned === 'number' && returned > 0) {
    assignedGeneration = returned
    resume.snapshotStaged(streamId, assignedGeneration)
    recoveryCoordinator?.bindDocumentGeneration(handle, streamId, assignedGeneration)
    if (syncSettled !== null) {
      settleCommit(syncSettled, assignedGeneration)
    }
    return assignedGeneration
  }

  assignedGeneration = 1
  resume.snapshotStaged(streamId, assignedGeneration)
  recoveryCoordinator?.bindDocumentGeneration(handle, streamId, assignedGeneration)
  settleCommit(syncSettled ?? true, assignedGeneration)
  return assignedGeneration
}

export function completeTerminalReplayBarrierAfterWrites(args: {
  handle: string
  seq: number
  streamId: unknown
  replayedUnits: number | null
  covered: boolean
  terminal: TerminalWebViewHandle | undefined
  resume: TerminalStreamResumeCursor
  recoveryCoordinator?: TerminalForegroundRecoveryCoordinator
  diagnostics: MobileTerminalDiagnostics
  connState?: string | null
  isStreamCurrent: () => boolean
}): void {
  const {
    connState,
    covered,
    diagnostics,
    handle,
    isStreamCurrent,
    recoveryCoordinator,
    replayedUnits,
    resume,
    seq,
    streamId,
    terminal
  } = args

  const finish = () => {
    if (!isStreamCurrent()) {
      return
    }
    if (resume.replayCompleted(streamId)) {
      const completedRecovery = recoveryCoordinator?.confirmReplayCommitted(handle, streamId)
      diagnostics.replayCompleted(handle, seq, replayedUnits, connState)
      if (completedRecovery) {
        diagnostics.foregroundRecovery({
          handle,
          connState: connState ?? 'connected',
          bufferMode: 'replay',
          outcomeBefore: 'pending-replay-end',
          outcomeAfter: 'replay-committed',
          generation: terminal?.currentGeneration?.() ?? null
        })
      }
    }
  }

  if (covered || !terminal?.flushWriteFence) {
    finish()
    return
  }

  terminal.flushWriteFence((status) => {
    if (status === 'committed') {
      finish()
    }
  })
}
