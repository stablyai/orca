import { onPtyDeliveryChanged, type DeliveryChange } from '../../pty/pane/delivery-changed'
import {
  registerPaneKeyTeardownListener,
  getPtyIdForPaneKey,
  ptyPaneKey
} from '../../pty/pane/key-state'
import type { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import type { AgentStatusState } from '../../../shared/agent-status/contracts/agent-status-types'
import { isTransientAuthBlockStatus } from '../../../shared/agent-status/lifecycle/agent-transitions'
import type { ProgramStatusFacet } from '../../../shared/program-status/facet'
import { normalizeTerminalTitle } from '../../../shared/agent-status/title/agent-title-status'
import {
  getSyntheticAgentTitleProfile,
  shouldDriveSyntheticAgentTitleFromHook,
  type SyntheticAgentTitleProfile
} from '../../../shared/agent-status/title/synthetic-agent-title'
import {
  advanceSyntheticTitleSpinnerEntries,
  getSyntheticTitleSpinnerPaneKeyToStop,
  type SyntheticTitleSpinnerEntry
} from '../../runtime/terminal/title/synthetic-title-spinner'
import { shouldSendSyntheticTitleFrame } from '../../runtime/terminal/title/synthetic-title-visibility'
import { shouldCopySyntheticTitleFrameToPtyData } from '../../runtime/terminal/title/synthetic-title-frame-routing'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { PtyRendererDelivery } from '../../runtime/terminal/pty/pty-host-bindings'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../../shared/native-chat/input/questions/codex-async-question-input'
import { windowHearsPty } from '../../runtime/client/events/window-relay-guard'

// Agent redraws can overwrite one-shot OSC titles; reassert at Pi's 80ms cadence.
const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']
const SPINNER_INTERVAL_MS = 80
const syntheticTitleSpinnerByPaneKey = new Map<
  string,
  SyntheticTitleSpinnerEntry<SyntheticAgentTitleProfile>
>()
let syntheticTitleSpinnerTimer: ReturnType<typeof setInterval> | null = null
/** What one pane's current needs-input stretch has already rung for. */
type NeedsInputBellState = {
  /** The prompt the last needs-input frame showed; restating it is not a new request. */
  lastPromptKey: string
  /** Async questions stay open across the turn, so one that resurfaces after an approval stays rung. */
  rungAsyncQuestionKeys: Set<string>
}
// Why: hooks restate a held wait on every event (Codex re-sends one per tool call while an async
// question stays open), so ringing on each restatement becomes an OS notification every few seconds.
const needsInputBellByPaneKey = new Map<string, NeedsInputBellState>()

type Question = { promptKey: string; asyncQuestion: boolean; suppressBell?: boolean }
const pendingBells = new Map<string, { question: Question; label: string }>()

type SyntheticTitleHost = {
  deliverBell?: (ptyId: string, emit: () => void) => boolean
  runtime: () => OrcaRuntimeService | null | undefined
  windowFor: (ptyId: string) => PtyRendererDelivery | null
  isVisible: (window: PtyRendererDelivery) => boolean
  getSettings: () => Parameters<typeof shouldCopySyntheticTitleFrameToPtyData>[0]
}

let host: SyntheticTitleHost | undefined

function isSyntheticTitleWindowVisible(window: PtyRendererDelivery | null | undefined): boolean {
  return !!window && !window.isDestroyed() && !!host?.isVisible(window)
}

function sendSyntheticTitle(
  ptyId: string,
  data: string,
  options: { force?: boolean; semantic?: boolean } = {}
): void {
  const window = host?.windowFor(ptyId)
  // Throttle decorative frames; force final/permission frames because they drive BEL.
  const deliverToWindow = shouldSendSyntheticTitleFrame({
    force: options.force === true,
    windowVisible: isSyntheticTitleWindowVisible(window)
  })
  // Semantic updates must reach unseen/headless trackers or readiness retains stale ready titles.
  if (!deliverToWindow && options.semantic !== true) {
    return
  }
  // Feed the tracker before checking for windows; fabricated bytes must never enter emulator/tails/transcripts/stats.
  host?.runtime()?.parts.ingestion.ingestSyntheticTitleFrame(ptyId, data)
  if (!deliverToWindow || !window || window.isDestroyed() || !windowHearsPty(ptyId)) {
    return
  }
  // Only legacy renderer authority parses these bytes; main authority would mint phantom ACKs (synthetic-title-frame-routing.ts).
  if (shouldCopySyntheticTitleFrameToPtyData(host?.getSettings())) {
    window.webContents.send('pty:data', { id: ptyId, data })
  }
}

function canSendDecorativeSyntheticTitle(): boolean {
  for (const paneKey of syntheticTitleSpinnerByPaneKey.keys()) {
    const ptyId = getPtyIdForPaneKey(paneKey)
    if (ptyId && isSyntheticTitleWindowVisible(host?.windowFor(ptyId))) {
      return true
    }
  }
  return false
}

export function stopSyntheticTitleSpinner(paneKey: string): void {
  pendingBells.delete(paneKey)
  needsInputBellByPaneKey.delete(paneKey)
  removeSpinner(paneKey)
}

function removeSpinner(paneKey: string): void {
  if (syntheticTitleSpinnerByPaneKey.delete(paneKey)) {
    stopSyntheticTitleSpinnerTimerIfIdle()
  }
}

export function stopSyntheticTitleSpinnerTimer(): void {
  if (syntheticTitleSpinnerTimer) {
    clearInterval(syntheticTitleSpinnerTimer)
    syntheticTitleSpinnerTimer = null
  }
}

function stopSyntheticTitleSpinnerTimerIfIdle(): void {
  if (syntheticTitleSpinnerByPaneKey.size === 0) {
    stopSyntheticTitleSpinnerTimer()
  }
}

function tickSyntheticTitleSpinners(): void {
  if (!canSendDecorativeSyntheticTitle()) {
    stopSyntheticTitleSpinnerTimer()
    return
  }
  const ticks = advanceSyntheticTitleSpinnerEntries({
    entries: syntheticTitleSpinnerByPaneKey,
    frameCount: SPINNER_FRAMES.length,
    getPtyIdForPaneKey
  })
  for (const tick of ticks) {
    sendSyntheticTitle(
      tick.ptyId,
      `\x1b]0;${SPINNER_FRAMES[tick.frame]} ${tick.profile.workingLabel}\x07`
    )
  }
  stopSyntheticTitleSpinnerTimerIfIdle()
}

function ensureSyntheticTitleSpinnerTimer(): void {
  if (
    syntheticTitleSpinnerTimer ||
    syntheticTitleSpinnerByPaneKey.size === 0 ||
    !canSendDecorativeSyntheticTitle()
  ) {
    return
  }
  // Share one timer to avoid multiplying idle wakeups per working pane.
  syntheticTitleSpinnerTimer = setInterval(tickSyntheticTitleSpinners, SPINNER_INTERVAL_MS)
}

export function resumeSyntheticTitleSpinnerTimer(): void {
  ensureSyntheticTitleSpinnerTimer()
}

function isNeedsInputState(agentState: AgentStatusState): boolean {
  return agentState === 'blocked' || agentState === 'waiting'
}

function rememberQuestion(paneKey: string, question: Question): void {
  const state = needsInputBellByPaneKey.get(paneKey) ?? {
    lastPromptKey: '',
    rungAsyncQuestionKeys: new Set<string>()
  }
  state.lastPromptKey = question.promptKey
  if (question.asyncQuestion) {
    state.rungAsyncQuestionKeys.add(question.promptKey)
  }
  needsInputBellByPaneKey.set(paneKey, state)
}

function sendQuestion(paneKey: string, question: Question, label: string): void {
  const ptyId = getPtyIdForPaneKey(paneKey)
  if (!ptyId && !host?.deliverBell) {
    return
  }
  const bell = needsInputBellByPaneKey.get(paneKey)
  // Approvals have no request id, but async questions can resurface after another prompt.
  const rings =
    bell?.lastPromptKey !== question.promptKey &&
    !(question.asyncQuestion && bell?.rungAsyncQuestionKeys.has(question.promptKey))
  const title = `\x1b]0;${label}\x07`
  if (ptyId && host?.deliverBell && !windowHearsPty(ptyId)) {
    pendingBells.delete(paneKey)
    sendSyntheticTitle(ptyId, title, { force: true })
    return
  }
  if (rings && host?.deliverBell) {
    if (!ptyId || !host.windowFor(ptyId)) {
      pendingBells.set(paneKey, { question, label })
      if (ptyId) {
        sendSyntheticTitle(ptyId, title, { force: true })
      }
      return
    }
    if (
      !host.deliverBell(ptyId, () => sendSyntheticTitle(ptyId, `${title}\x07`, { force: true }))
    ) {
      pendingBells.set(paneKey, { question, label })
      return
    }
  } else if (ptyId) {
    sendSyntheticTitle(ptyId, rings ? `${title}\x07` : title, { force: true })
  }
  pendingBells.delete(paneKey)
  rememberQuestion(paneKey, question)
}

function retryPendingBell(paneKey: string): void {
  const pending = pendingBells.get(paneKey)
  if (pending) {
    sendQuestion(paneKey, pending.question, pending.label)
  }
}

function resumeSyntheticTitles(change: DeliveryChange): void {
  if (change === 'visible') {
    ensureSyntheticTitleSpinnerTimer()
    return
  }
  if ('paneKey' in change) {
    retryPendingBell(change.paneKey)
    return
  }
  // The new holder never saw the last frame. Paint it immediately when resuming a paused turn.
  const paused = !syntheticTitleSpinnerTimer
  ensureSyntheticTitleSpinnerTimer()
  if (paused && syntheticTitleSpinnerTimer) {
    tickSyntheticTitleSpinners()
  }
  if ('ptyIds' in change) {
    for (const id of change.ptyIds) {
      const paneKey = ptyPaneKey.get(id)
      if (paneKey && getPtyIdForPaneKey(paneKey) === id) {
        retryPendingBell(paneKey)
      }
    }
    return
  }
  for (const paneKey of pendingBells.keys()) {
    const id = getPtyIdForPaneKey(paneKey)
    if (id && host?.windowFor(id)?.webContents.id === change.defaultWindowId) {
      retryPendingBell(paneKey)
    }
  }
}

export function driveSyntheticTitleFromHook(
  paneKey: string,
  agentState: AgentStatusState,
  profile: SyntheticAgentTitleProfile,
  /** Identifies what the agent is waiting on; a new prompt in the same wait rings again. */
  needsInput: Question = {
    promptKey: '',
    asyncQuestion: false
  }
): void {
  const needsUserInput = isNeedsInputState(agentState)
  if (needsUserInput && !needsInput.suppressBell) {
    removeSpinner(paneKey)
    sendQuestion(paneKey, needsInput, profile.permissionLabel)
    return
  }
  pendingBells.delete(paneKey)
  needsInputBellByPaneKey.delete(paneKey)
  const ptyId = getPtyIdForPaneKey(paneKey)
  if (!ptyId) {
    return
  }
  if (agentState === 'working') {
    // Emit immediately so visible startup does not wait for the next 80ms tick.
    const existing = syntheticTitleSpinnerByPaneKey.get(paneKey)
    const frame = existing ? existing.frame : 0
    sendSyntheticTitle(ptyId, `\x1b]0;${SPINNER_FRAMES[frame]} ${profile.workingLabel}\x07`, {
      semantic: true
    })
    if (existing) {
      // Refresh profile after mid-pane agent changes so final idle/permission labels stay correct.
      existing.profile = profile
      return
    }
    syntheticTitleSpinnerByPaneKey.set(paneKey, { frame, profile })
    ensureSyntheticTitleSpinnerTimer()
    return
  }
  // Stop before the next tick can restore working; only permission frames ring BEL, completion owns its own notifications.
  stopSyntheticTitleSpinner(paneKey)
  const label = needsUserInput ? profile.permissionLabel : profile.idleLabel
  sendSyntheticTitle(ptyId, `\x1b]0;${label}\x07`, { force: true })
}

// Why: a profile that leaves working titles to the agent never overwrites the rest label Orca
// wrote, so an agent that paints no working title (Codex with its activity title off) would read
// as at rest for the whole next turn, to tui-idle, mailbox delivery and the tab alike.
function retractSyntheticRestTitle(paneKey: string, profile: SyntheticAgentTitleProfile): void {
  const ptyId = getPtyIdForPaneKey(paneKey)
  const title = ptyId ? host?.runtime()?.parts.output.getTrackedPtyTitle(ptyId) : null
  if (
    !ptyId ||
    !title ||
    ![profile.idleLabel, profile.permissionLabel].some(
      (label) => normalizeTerminalTitle(label) === title
    )
  ) {
    return
  }
  // One frame and no spinner timer, so the agent's own titles still win whenever it paints them.
  sendSyntheticTitle(ptyId, `\x1b]0;${SPINNER_FRAMES[0]} ${profile.workingLabel}\x07`, {
    semantic: true
  })
}

export function initializeSyntheticTitleRuntime(
  agentHookServer: AgentHookServer,
  desktop: SyntheticTitleHost
): () => void {
  host = desktop
  const offDelivery = onPtyDeliveryChanged(resumeSyntheticTitles)
  // Drop torn-down PTYs explicitly or the shared timer loops forever on no-op sends.
  const offTeardown = registerPaneKeyTeardownListener(stopSyntheticTitleSpinner)
  // Retire spinners on both pane-status clear and user dismissal; either can otherwise leave finished agents looking active (#13890).
  const offClear = agentHookServer.subscribePaneStatusClear((clear) => {
    const paneKey = getSyntheticTitleSpinnerPaneKeyToStop(clear)
    if (paneKey) {
      stopSyntheticTitleSpinner(paneKey)
    }
  })
  const offDrop = agentHookServer.subscribeStatusDrop(stopSyntheticTitleSpinner)
  // Window-only replays after startup must never trigger another bell.
  const offStatus = agentHookServer.subscribeEnrichedStatus(driveSyntheticTitleFromHookStatus)
  return () => {
    offDelivery()
    offStatus()
    offDrop()
    offClear()
    offTeardown()
    stopSyntheticTitleSpinnerTimer()
    syntheticTitleSpinnerByPaneKey.clear()
    pendingBells.clear()
    needsInputBellByPaneKey.clear()
    host = undefined
  }
}

type TitleStatus = {
  paneKey: string
  payload: {
    state: AgentStatusState
    agentType?: string
    toolName?: string
    toolInput?: string
    interactivePrompt?: string
  }
  programStatus?: ProgramStatusFacet | null
  providerSessionOnly?: boolean
  structuredHost?: unknown
  restoredUnconfirmed?: boolean
}

function questionOf(event: TitleStatus): Question {
  const { toolName, toolInput, interactivePrompt, state } = event.payload
  return {
    promptKey: JSON.stringify([toolName ?? null, interactivePrompt ?? toolInput ?? null]),
    asyncQuestion: toolName === CODEX_ASYNC_QUESTION_TOOL,
    suppressBell: isTransientAuthBlockStatus({ state, programStatus: event.programStatus })
  }
}

export function restoreSyntheticTitleQuestion(row: TitleStatus, saved?: TitleStatus): void {
  if (!isNeedsInputState(row.payload.state) || row.providerSessionOnly || row.structuredHost) {
    return
  }
  const prior = row.restoredUnconfirmed ? row : saved
  if (prior && isNeedsInputState(prior.payload.state)) {
    const question = questionOf(prior)
    if (!question.suppressBell) {
      rememberQuestion(row.paneKey, question)
    }
  }
  if (!row.restoredUnconfirmed) {
    driveSyntheticTitleFromHookStatus(row)
  }
}

export function driveSyntheticTitleFromHookStatus(event: TitleStatus): void {
  // Identity refreshes have no turn state; structured rows have no PTY title.
  if (event.providerSessionOnly || event.structuredHost) {
    return
  }
  pendingBells.delete(event.paneKey)
  // Inject hook-derived idle/permission frames that native OSC titles can omit.
  const profile = getSyntheticAgentTitleProfile(event.payload.agentType)
  if (!profile) {
    return
  }
  // Profiles that leave working titles to the agent never reach the drive below on working.
  const needsInput = isNeedsInputState(event.payload.state)
  if (!needsInput) {
    needsInputBellByPaneKey.delete(event.paneKey)
  }
  if (shouldDriveSyntheticAgentTitleFromHook(event.payload.agentType, event.payload.state)) {
    driveSyntheticTitleFromHook(
      event.paneKey,
      event.payload.state,
      profile,
      needsInput ? questionOf(event) : undefined
    )
  } else if (event.payload.state === 'working' && profile.synthesizeTerminalTitle !== false) {
    retractSyntheticRestTitle(event.paneKey, profile)
  }
}
