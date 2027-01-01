// Fence, Sleep, then prove exit; refusal lifts the fence but leaves already-slept workspaces restorable.
import { wslMoveRewriteDrives, type WslMoveCutover } from '#shared/wsl-move/wsl-move-cutover'
import type { WslMoveOtherDaemon } from '#shared/wsl-move/wsl-move-other-daemon'
import type {
  WslMoveMissingWorkspaceReason,
  WslMovePauseReason
} from '#shared/wsl-move/wsl-move-pause-reason'
import type { WslMoveTerminalStopCause } from '#shared/wsl-move/wsl-move-terminal-stop-cause'
import type { WslMoveLiveTerminalKind } from '#shared/wsl-move/wsl-move-live-terminal'
import type { WslMoveExitProof, WslMoveExitProofScope } from './wsl-move-exit-proof'
import type { WslMappedDrive } from '#shared/wsl-move/wsl-mapped-drive-paths'
import { errorMessage } from '#shared/errors/error-message'
import { decodeSavedLocalPtyId } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { wslMovePauseErrorWindow } from './wsl-move-pause-refusal'
import type {
  WslMoveRestoreHintCapture,
  WslMoveRestoreHintPane
} from '../terminal-state/wsl-move-restore-hints'
import {
  assessWslMoveTerminals,
  wslMoveChatBlockers,
  type WslMoveGateBlocker,
  type WslMoveGateInputs
} from './wsl-move-terminal-gate'

type WslMoveQuiesceScope = {
  workspaceIds: readonly string[]
  workspaceKeys: ReadonlySet<string>
  /** Capture daemon session and distro before Sleep. */
  panes: readonly WslMoveRestoreHintPane[]
}

export type WslMoveSleepResult = {
  failedWorktreeIds: string[]
  pauseReason?: WslMovePauseReason
  missingWorkspaceReason?: WslMoveMissingWorkspaceReason
  /** With `terminal_stop`, for telemetry. */
  terminalStopCause?: WslMoveTerminalStopCause
  /** With `terminal_stop`: the workspaces whose terminals `terminalNames` may name. */
  terminalsToCloseIn?: string[]
  /** Of the terminals still running there, for the user only. */
  terminalNames?: string[]
  /** Chats paused though nothing proved their agent gone, for telemetry's count. */
  unprovenChatIds?: string[]
}

export type WslMoveQuiesceDeps = {
  gateInputs: () => Promise<WslMoveGateInputs>
  /** Return failed workspaces; reject if the renderer cannot answer. `pausedIds` are the ones this
   *  pause's earlier attempts already paused. */
  sleepWorkspaces: (
    workspaceIds: readonly string[],
    pausedIds: readonly string[]
  ) => Promise<WslMoveSleepResult>
  /** How many terminals of the workspace ended only after a Sleep was given up, for telemetry. */
  lateSleepEnds?: (workspaceId: string) => number
  listPanes: () => readonly WslMoveRestoreHintPane[]
  /** Include degraded-mode PTYs absent from daemon censuses. */
  livePtyIds: (workspaceIds: readonly string[]) => readonly string[]
  /** The name the user knows a terminal by; null for one in no saved tab. */
  terminalName?: (sessionId: string) => string | null
  captureRestoreHints: (
    panes: WslMoveQuiesceScope['panes'],
    distro: string,
    mappedDrives: readonly WslMappedDrive[]
  ) => Promise<WslMoveRestoreHintCapture>
  proveExited: (scope: WslMoveExitProofScope) => Promise<WslMoveExitProof>
  writeCutover: (cutover: WslMoveCutover) => void
  removeCutover: (migrationId: string) => void
  now: () => Date
  /** Between Sleep attempts; tests skip the wait. */
  wait?: (ms: number) => Promise<void>
}

// A Sleep can fail once and succeed when tried again; only a repeat refuses.
const SLEEP_ATTEMPTS = 3
const SLEEP_RETRY_MS = 1_000

/** Sleeps the workspaces, again for the ones that failed; returns those that kept failing. */
export async function sleepUntilPaused(
  deps: Pick<WslMoveQuiesceDeps, 'sleepWorkspaces' | 'wait'>,
  workspaceIds: readonly string[]
): Promise<WslMoveSleepResult> {
  let pending = workspaceIds
  for (let attempt = 1; ; attempt += 1) {
    const pendingIds = new Set(pending)
    const slept = await deps.sleepWorkspaces(
      pending,
      workspaceIds.filter((id) => !pendingIds.has(id))
    )
    if (slept.failedWorktreeIds.length === 0 || attempt >= SLEEP_ATTEMPTS) {
      return slept
    }
    pending = slept.failedWorktreeIds
    await (deps.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(
      SLEEP_RETRY_MS * attempt
    )
  }
}

/** Sleeps the workspaces, and names the chats that started work after the gate passed. */
export async function pauseUnlessChatsWork(
  deps: Pick<WslMoveQuiesceDeps, 'sleepWorkspaces' | 'wait'>,
  workspaceIds: readonly string[],
  gateInputs: () => Promise<WslMoveGateInputs>
): Promise<{ slept: WslMoveSleepResult; blockers: WslMoveGateBlocker[] }> {
  const slept = await sleepUntilPaused(deps, workspaceIds)
  const blockers = await chatsBlockingWslMovePause(slept, gateInputs)
  if (slept.pauseReason !== 'chat_running' || blockers.length > 0) {
    return { slept, blockers }
  }
  // Its turn may have just ended. Only once more: a process left by an earlier run never ends.
  const again = await sleepUntilPaused(deps, workspaceIds)
  return { slept: again, blockers: await chatsBlockingWslMovePause(again, gateInputs) }
}

async function chatsBlockingWslMovePause(
  slept: WslMoveSleepResult,
  gateInputs: () => Promise<WslMoveGateInputs>
): Promise<WslMoveGateBlocker[]> {
  if (slept.pauseReason !== 'chat_running' && slept.pauseReason !== 'chat_unverifiable') {
    return []
  }
  return wslMoveChatBlockers((await gateInputs()).chats)
}

type WslMoveQuiesceRefusalReason =
  | 'terminals-blocked'
  | 'terminals-changed'
  | 'quiesce-in-progress'
  | 'fence-failed'
  | 'renderer-unavailable'
  | 'sleep-timed-out'
  | 'sleep-failed'
  | 'terminals-live'
  | 'exit-unverifiable'
  | 'journal-failed'
  | 'quiesce-failed'

export type WslMoveQuiesceResult =
  | {
      outcome: 'quiesced'
      /** Carries `terminalRestoreHints`, so a crash after quiesce keeps them. */
      cutover: WslMoveCutover
      /** The whole capture, including the panes that had no folder to keep, for the preview. */
      restoreHints: WslMoveRestoreHintCapture
    }
  | {
      outcome: 'refused'
      reason: WslMoveQuiesceRefusalReason
      blockers?: WslMoveGateBlocker[]
      failedWorktreeIds?: string[]
      pauseReason?: WslMovePauseReason
      missingWorkspaceReason?: WslMoveMissingWorkspaceReason
      liveSessionIds?: string[]
      liveTerminal?: WslMoveLiveTerminalKind
      terminalStopCause?: WslMoveTerminalStopCause
      terminalNames?: string[]
      windowTitle?: string
      otherDaemon?: WslMoveOtherDaemon
      detail?: string
      /** False if journal removal failed and the fence remains. */
      fenceLifted: boolean
    }

type Refusal = Extract<WslMoveQuiesceResult, { outcome: 'refused' }>

// The durable journal cannot serialize concurrent quiesces within this process.
const quiescingJournalKeys = new Set<string>()

export async function quiesceWslMove(
  prepared: WslMoveCutover,
  scope: WslMoveQuiesceScope,
  deps: WslMoveQuiesceDeps
): Promise<WslMoveQuiesceResult> {
  if (prepared.phase !== 'prepared') {
    throw new Error('wsl_move_not_prepared')
  }
  if (quiescingJournalKeys.has(prepared.journalKey)) {
    return { outcome: 'refused', reason: 'quiesce-in-progress', fenceLifted: true }
  }
  quiescingJournalKeys.add(prepared.journalKey)
  try {
    return await quiesceUnderLock(prepared, scope, deps)
  } finally {
    quiescingJournalKeys.delete(prepared.journalKey)
  }
}

async function quiesceUnderLock(
  prepared: WslMoveCutover,
  scope: WslMoveQuiesceScope,
  deps: WslMoveQuiesceDeps
): Promise<WslMoveQuiesceResult> {
  const gate = assessWslMoveTerminals(await deps.gateInputs())
  if (gate.verdict === 'blocked') {
    return {
      outcome: 'refused',
      reason: 'terminals-blocked',
      blockers: gate.blockers,
      fenceLifted: true
    }
  }
  const fenced: WslMoveCutover = {
    ...prepared,
    phase: 'source-fenced',
    updatedAt: deps.now().toISOString()
  }
  try {
    deps.writeCutover(fenced)
  } catch (error) {
    return {
      outcome: 'refused',
      reason: 'fence-failed',
      detail: errorMessage(error),
      fenceLifted: true
    }
  }
  const refuse = (refusal: Omit<Refusal, 'outcome' | 'fenceLifted'>): Refusal => {
    try {
      deps.removeCutover(fenced.migrationId)
      return { outcome: 'refused', ...refusal, fenceLifted: true }
    } catch (error) {
      console.warn('[wsl-move] Could not lift the fence after a refused quiesce:', error)
      return { outcome: 'refused', ...refusal, fenceLifted: false }
    }
  }

  try {
    // The fence prevents spawns, but existing shells can still start commands.
    const fencedGate = assessWslMoveTerminals(await deps.gateInputs())
    if (fencedGate.verdict === 'blocked') {
      return refuse({ reason: 'terminals-blocked', blockers: fencedGate.blockers })
    }
    // A tab opened or restarted since the first Sleep: the move holds no history for it.
    const paused = new Set(scope.panes.map(({ sessionId }) => decodeSavedLocalPtyId(sessionId)))
    if (deps.listPanes().some(({ sessionId }) => !paused.has(decodeSavedLocalPtyId(sessionId)))) {
      return refuse({ reason: 'terminals-changed' })
    }
  } catch (error) {
    return refuse({ reason: 'quiesce-failed', detail: errorMessage(error) })
  }

  try {
    const { slept, blockers } = await pauseUnlessChatsWork(
      deps,
      scope.workspaceIds,
      deps.gateInputs
    )
    if (blockers.length > 0) {
      return refuse({ reason: 'terminals-blocked', blockers })
    }
    if (slept.failedWorktreeIds.length > 0) {
      return refuse({ reason: 'sleep-failed', ...slept })
    }
  } catch (error) {
    const detail = errorMessage(error)
    const reason =
      detail === 'renderer_unavailable'
        ? 'renderer-unavailable'
        : detail === 'worktree_sleep_timeout'
          ? 'sleep-timed-out'
          : 'sleep-failed'
    return refuse({ reason, detail, windowTitle: wslMovePauseErrorWindow(error) })
  }

  try {
    return await proveAndRecord(fenced, scope, deps, refuse)
  } catch (error) {
    return refuse({ reason: 'quiesce-failed', detail: errorMessage(error) })
  }
}

async function proveAndRecord(
  fenced: WslMoveCutover,
  scope: WslMoveQuiesceScope,
  deps: WslMoveQuiesceDeps,
  refuse: (refusal: Omit<Refusal, 'outcome' | 'fenceLifted'>) => Refusal
): Promise<WslMoveQuiesceResult> {
  // Sleeping removes pane processes, so use live-session evidence rather than the pane gate.
  const live = deps.livePtyIds(scope.workspaceIds)
  if (live.length > 0) {
    const terminalNames = [
      ...new Set(live.flatMap((id) => deps.terminalName?.(decodeSavedLocalPtyId(id)) ?? []))
    ]
    return refuse({
      reason: 'terminals-live',
      liveSessionIds: [...live],
      liveTerminal: 'moved_recorded',
      terminalNames
    })
  }
  const distro = fenced.manifest.source.distro
  const mappedDrives = fenced.mappedDrives ?? []
  const restoreHints = await deps.captureRestoreHints(
    scope.panes,
    distro,
    wslMoveRewriteDrives(fenced)
  )
  const sessionIds = new Set(scope.panes.map((pane) => pane.sessionId))
  // Check exit last to catch sessions revived during hint capture.
  const proof = await deps.proveExited({
    distro,
    mappedDrives,
    workspaceKeys: scope.workspaceKeys,
    sessionIds
  })
  if (proof.verdict === 'live') {
    return refuse({
      reason: 'terminals-live',
      liveSessionIds: proof.sessionIds,
      liveTerminal: proof.liveTerminal,
      terminalNames: proof.terminalNames
    })
  }
  if (proof.verdict === 'unverifiable') {
    return refuse({
      reason: 'exit-unverifiable',
      detail: proof.reason,
      pauseReason: proof.pauseReason,
      otherDaemon: proof.otherDaemon,
      terminalNames: proof.terminalNames
    })
  }
  // The fence stops new terminals, not a message that starts a chat's agent again.
  const blockers = wslMoveChatBlockers((await deps.gateInputs()).chats)
  if (blockers.length > 0) {
    return refuse({ reason: 'terminals-blocked', blockers })
  }
  const quiesced: WslMoveCutover = {
    ...fenced,
    phase: 'quiesced',
    updatedAt: deps.now().toISOString(),
    provenExitedSessionIds: [...sessionIds],
    terminalRestoreHints: restoreHints.hints.map((hint) => ({ ...hint }))
  }
  try {
    deps.writeCutover(quiesced)
  } catch (error) {
    return refuse({ reason: 'journal-failed', detail: errorMessage(error) })
  }
  return { outcome: 'quiesced', cutover: quiesced, restoreHints }
}
