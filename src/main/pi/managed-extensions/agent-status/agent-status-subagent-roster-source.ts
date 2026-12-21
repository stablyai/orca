// Hold Pi completion until its observed subagents finish.

import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'
import { HOOK_REQUEST_MAX_BYTES } from '../../../../shared/agent-hook-listener/request-body'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  AGENT_TYPE_MAX_LENGTH
} from '../../../../shared/agent-status/contracts/agent-status-field-normalization'
import { AGENT_SUBAGENT_ID_MAX_LENGTH } from '../../../../shared/agent-status/contracts/agent-status-subagent-snapshot'
import { getPiSubagentTranscriptSourceLines } from './agent-status-subagent-transcript-source'

export const PI_NATIVE_CHAT_SUBAGENTS_STATUS_KEY = 'orca-subagents'
export const PI_CHILD_WORK_ROSTER_MAX_BYTES = 256 * 1024
export const PI_CHILD_WORK_ROSTER_MAX_ENTRIES = 256
export const PI_CHILD_WORK_COMMAND_ID_PREFIX = 'command:'
// Reserve enough bytes for 256 valid non-surrogate 64-char UTF-8 endings (`"id":"completed",`).
const PI_NATIVE_CHAT_ENDED_RESERVE_BYTES =
  PI_CHILD_WORK_ROSTER_MAX_ENTRIES * (AGENT_SUBAGENT_ID_MAX_LENGTH * 3 + 16) + 16

// Build retried/coalesced posts from the roster live at delivery.
export function getPiSubagentSnapshotSourceLines(): string[] {
  return [
    'type SubagentDetail = { agentType?: string; description?: string; transcriptPath?: string; startedAt: number; workflow?: boolean; parent?: string; registration?: object }',
    'type SubagentOmpPackage = { AgentRegistry?: { global?: () => { get?: (id: string) => { sessionFile?: unknown } | undefined } | undefined } }',
    'type SubagentRoster = { active: Set<string>; exited?: Set<string>; details?: Map<string, SubagentDetail>; ompPackage?: SubagentOmpPackage; waiting: boolean; ownsPane?: boolean; runGeneration?: number; endedRunGeneration?: number; completionPostedGeneration?: number; parked?: Map<string, Map<string, SubagentDetail>>; onEvent?: (event: unknown, forcedStatus?: string) => void; listener?: (event: unknown) => void; onRunnerExit?: (event: unknown) => void; runnerExitListener?: (event: unknown) => void; runnerExitCheck?: ReturnType<typeof setTimeout> | null; onRunnerExitSettled?: () => void; heldTurnRepostCheck?: ReturnType<typeof setTimeout> | null; lastChildEventAt?: number }',
    // Half the host body limit also bounds roster JSON structure tokens.
    `const HOOK_BODY_BUDGET_BYTES = ${Math.floor(HOOK_REQUEST_MAX_BYTES / 2)}`,
    'const SUBAGENTS_FIELD_BYTES = Buffer.byteLength(\',"subagents":[]\')',
    `const NATIVE_CHAT_ROSTER_MAX_BYTES = ${PI_CHILD_WORK_ROSTER_MAX_BYTES}`,
    `const NATIVE_CHAT_ROSTER_MAX_ENTRIES = ${PI_CHILD_WORK_ROSTER_MAX_ENTRIES}`,
    `const NATIVE_CHAT_ENDED_RESERVE_BYTES = ${PI_NATIVE_CHAT_ENDED_RESERVE_BYTES}`,
    'const NATIVE_CHAT_SUBAGENTS_BUDGET_BYTES = NATIVE_CHAT_ROSTER_MAX_BYTES - 1 - NATIVE_CHAT_ENDED_RESERVE_BYTES',
    'const NATIVE_CHAT_ENDED_FIELD_BYTES = Buffer.byteLength(\',"ended":{}\')',
    'let subagentRoster: SubagentRoster | null = null',
    '',
    // Exited runners and workflow leads hold the pane without contributing visible child rows.
    'function isVisibleSubagent(roster: SubagentRoster, id: string): boolean {',
    '  return roster.active.has(id) && !roster.exited?.has(id) && roster.details?.get(id)?.workflow !== true',
    '}',
    '',
    'function subagentPreview(value: string | undefined, maxLength: number): string | undefined {',
    "  if (typeof value !== 'string') return undefined",
    "  let preview = value.slice(0, maxLength * 8 + 64).trimStart().replace(/[\\r\\n\\u2028\\u2029]+/g, ' ').slice(0, maxLength)",
    '  if (preview.length < maxLength) preview = preview.trimEnd()',
    '  else if (/[\\ud800-\\udbff]$/.test(preview)) preview = preview.slice(0, -1)',
    '  return preview || undefined',
    '}',
    '',
    // Skip ids the native-chat host would reject so they cannot consume window slots.
    'function isNativeChatSubagentId(id: string): boolean {',
    '  const trimmed = id.trim()',
    `  return trimmed.length > 0 && trimmed.length <= ${AGENT_SUBAGENT_ID_MAX_LENGTH} && !/[\\x00-\\x1f\\x7f]/.test(trimmed) && !trimmed.startsWith('${PI_CHILD_WORK_COMMAND_ID_PREFIX}')`,
    '}',
    '',
    ...getPiSubagentTranscriptSourceLines(),
    '',
    // Reserve budget for active base rows first; attach transcriptPath only from remaining budget.
    'function subagentPayload(byteBudget: number, maxEntries = Infinity, idFilter?: (id: string) => boolean): Record<string, unknown> {',
    '  if (!subagentRoster) return {}',
    '  const subagents: Record<string, unknown>[] = []',
    '  const transcriptPaths: (string | undefined)[] = []',
    '  let bytes = SUBAGENTS_FIELD_BYTES',
    '  for (const id of subagentRoster.active) {',
    '    if (subagents.length >= maxEntries) break',
    '    if (!isVisibleSubagent(subagentRoster, id)) continue',
    '    if (idFilter && !idFilter(id)) continue',
    '    const detail = subagentRoster.details?.get(id)',
    `    const agentType = subagentPreview(detail?.agentType, ${AGENT_TYPE_MAX_LENGTH})`,
    `    const description = subagentPreview(detail?.description, ${AGENT_STATUS_TOOL_INPUT_MAX_LENGTH})`,
    "    const row: Record<string, unknown> = { id, state: 'working', startedAt: detail?.startedAt ?? 0, ...(agentType ? { agentType } : {}), ...(description ? { description } : {}) }",
    '    const rowBytes = Buffer.byteLength(JSON.stringify(row)) + (subagents.length > 0 ? 1 : 0)',
    '    if (bytes + rowBytes > byteBudget) continue',
    '    bytes += rowBytes',
    '    subagents.push(row)',
    '    transcriptPaths.push(detail?.transcriptPath ?? (isOmpRuntime() ? readSubagentTranscriptPath({}, id) : undefined))',
    '  }',
    '  for (let i = 0; i < subagents.length; i += 1) {',
    '    const transcriptPath = transcriptPaths[i]',
    '    if (!transcriptPath) continue',
    '    const delta = Buffer.byteLength(\',"transcriptPath":\' + JSON.stringify(transcriptPath))',
    '    if (bytes + delta > byteBudget) continue',
    '    bytes += delta',
    '    subagents[i].transcriptPath = transcriptPath',
    '  }',
    '  return subagents.length > 0 ? { subagents } : {}',
    '}',
    '',
    // Native chat strips the hook endpoint, so its adapter reads the roster within the host frame caps.
    'let nativeChatUi: { setStatus?: (key: string, text: string | undefined) => void } | null = null',
    'const nativeChatEndings = new Map<string, string>()',
    'let nativeChatLastLive = new Set<string>()',
    "let nativeChatRosterText = ''",
    'let nativeChatPublishQueued = false',
    'function captureNativeChatUi(ctx): void {',
    '  if (process.env.ORCA_STRUCTURED_SESSION && !isOmpRuntime()) nativeChatUi = ctx?.ui ?? null',
    '}',
    // Keep native chat frames within host byte/entry caps; prioritize settling previously published ids.
    'function nativeChatRosterChanged(): void {',
    '  if (!nativeChatUi || nativeChatPublishQueued) return',
    '  nativeChatPublishQueued = true',
    '  void Promise.resolve().then(() => {',
    '    nativeChatPublishQueued = false',
    '    const pendingEndings = new Map(nativeChatEndings)',
    '    nativeChatEndings.clear()',
    '    const subagents = (subagentPayload(NATIVE_CHAT_SUBAGENTS_BUDGET_BYTES, NATIVE_CHAT_ROSTER_MAX_ENTRIES, isNativeChatSubagentId).subagents as { id: string }[] | undefined) ?? []',
    '    const nextLive = new Set(subagents.map((row) => row.id))',
    '    const baseText = JSON.stringify({ subagents })',
    '    let bytes = Buffer.byteLength(baseText)',
    '    const endedEntries: [string, string][] = []',
    '    const appendEnding = (id: string, status: string): void => {',
    '      if (endedEntries.length >= NATIVE_CHAT_ROSTER_MAX_ENTRIES || nextLive.has(id) || id !== id.trim() || !isNativeChatSubagentId(id)) return',
    "      const entryBytes = Buffer.byteLength(JSON.stringify(id) + ':' + JSON.stringify(status)) + (endedEntries.length === 0 ? NATIVE_CHAT_ENDED_FIELD_BYTES : 1)",
    '      if (bytes + entryBytes > NATIVE_CHAT_ROSTER_MAX_BYTES) return',
    '      bytes += entryBytes',
    '      endedEntries.push([id, status])',
    '    }',
    '    for (const [id, status] of pendingEndings) {',
    '      if (nativeChatLastLive.has(id)) appendEnding(id, status)',
    '    }',
    '    for (const [id, status] of pendingEndings) {',
    '      if (!nativeChatLastLive.has(id)) appendEnding(id, status)',
    '    }',
    '    const text = endedEntries.length > 0 ? JSON.stringify({ subagents, ended: Object.fromEntries(endedEntries) }) : baseText',
    '    if (text === nativeChatRosterText) return',
    '    nativeChatLastLive = nextLive',
    '    nativeChatRosterText = text',
    '    try {',
    `      nativeChatUi?.setStatus?.('${PI_NATIVE_CHAT_SUBAGENTS_STATUS_KEY}', text)`,
    '    } catch {}',
    '  })',
    '}',
    ''
  ]
}

// Pi replaces registrations/buses and reloads modules; globalThis retains run state. OMP/Prime retain their bus.
export function getPiSubagentRosterSetupSourceLines(kind: PiAgentKind): string[] {
  return [
    '  const piEventBus = (pi as { events?: { __orcaPiSubagents?: SubagentRoster; __orcaPiSubagentsHeard?: boolean; __orcaPiRunnerExitsHeard?: boolean; on?: (name: string, handler: (event: unknown) => void) => void } }).events',
    kind === 'pi'
      ? '  const runStateHome: { __orcaPiSubagents?: SubagentRoster } | undefined = isOmpRuntime() ? piEventBus : (globalThis as { __orcaPiSubagents?: SubagentRoster })'
      : '  const runStateHome: { __orcaPiSubagents?: SubagentRoster } | undefined = piEventBus',
    // Adopt older in-process rosters with their existing subscriptions.
    '  const busRoster = piEventBus?.__orcaPiSubagents',
    '  const lifecycleState: SubagentRoster = busRoster ?? runStateHome?.__orcaPiSubagents ?? { active: new Set<string>(), waiting: false }',
    '  if (runStateHome) runStateHome.__orcaPiSubagents = lifecycleState',
    // Reload upgrades rosters created by older in-process builds.
    '  const subagentDetails = (lifecycleState.details ??= new Map<string, SubagentDetail>())',
    // A sibling may start the next run before this run settles; completion needs a per-run counter.
    '  lifecycleState.runGeneration ??= 0',
    '  lifecycleState.endedRunGeneration ??= 0',
    '  lifecycleState.completionPostedGeneration ??= -1',
    // OMP task children get separate buses; their subagents must not settle the lead pane.
    '  subagentRoster ??= lifecycleState',
    '  const ownsPaneRoster = subagentRoster === lifecycleState',
    '  if (ownsPaneRoster && pi?.pi) lifecycleState.ompPackage = pi.pi',
    // Distinguish children observed here from those inherited through reload.
    '  const registration = {}',
    '  function resetSubagentRoster(): void {',
    '    clearRunnerExitCheck()',
    '    clearHeldTurnRepostCheck()',
    '    lifecycleState.active.clear()',
    '    lifecycleState.exited?.clear()',
    '    subagentDetails.clear()',
    '    lifecycleState.waiting = false',
    '    nativeChatRosterChanged()',
    '  }',
    // Replaced Pi registrations lose their subscriptions; subscribe once per bus.
    '  if (ownsPaneRoster && piEventBus?.on && !piEventBus.__orcaPiSubagentsHeard && !busRoster?.listener) {',
    '    piEventBus.__orcaPiSubagentsHeard = true',
    "    piEventBus.on('task:subagent:lifecycle', (event: unknown) => lifecycleState.onEvent?.(event))",
    "    piEventBus.on('subagent:async-started', (event: unknown) => lifecycleState.onEvent?.(event, 'started'))",
    "    piEventBus.on('subagent:async-complete', (event: unknown) => lifecycleState.onEvent?.(event, 'completed'))",
    '  }',
    '  if (ownsPaneRoster && piEventBus?.on && !piEventBus.__orcaPiRunnerExitsHeard && !busRoster?.runnerExitListener) {',
    '    piEventBus.__orcaPiRunnerExitsHeard = true',
    "    piEventBus.on('subagent:process-terminal', (event: unknown) => lifecycleState.onRunnerExit?.(event))",
    '  }'
  ]
}

export function getPiSubagentRosterEventSourceLines(kind: PiAgentKind): string[] {
  return [
    // Runner exit can precede self-reported completion by ~150ms; allow that path and its wake turn first.
    '  const RUNNER_EXIT_GRACE_MS = 2000',
    // Re-post well inside the host freshness window, so live children never look silent.
    `  const HELD_TURN_REPOST_INTERVAL_MS = ${AGENT_STATUS_STALE_AFTER_MS / 3}`,
    // Stop restating a hold whose children report nothing for a day (pi-subagents' stale-run bound); host freshness then decays it.
    '  const HELD_TURN_MAX_QUIET_MS = 24 * 60 * 60 * 1000',
    '  function clearRunnerExitCheck(): void {',
    '    if (lifecycleState.runnerExitCheck != null) clearTimeout(lifecycleState.runnerExitCheck)',
    '    lifecycleState.runnerExitCheck = null',
    '  }',
    '  function clearHeldTurnRepostCheck(): void {',
    '    if (lifecycleState.heldTurnRepostCheck != null) clearTimeout(lifecycleState.heldTurnRepostCheck)',
    '    lifecycleState.heldTurnRepostCheck = null',
    '  }',
    // A child-held turn posts nothing of its own, so keep restating it with the live roster.
    '  function syncHeldTurnRepostCheck(): void {',
    ...(kind === 'pi' ? ['    if (rosterOnly) return'] : []),
    '    if (!isHeldByChildren()) {',
    '      clearHeldTurnRepostCheck()',
    '      return',
    '    }',
    '    if (lifecycleState.heldTurnRepostCheck != null) return',
    '    lifecycleState.heldTurnRepostCheck = setTimeout(() => {',
    '      lifecycleState.heldTurnRepostCheck = null',
    '      if (Date.now() - (lifecycleState.lastChildEventAt ??= Date.now()) >= HELD_TURN_MAX_QUIET_MS) return',
    '      if (lifecycleState.waiting) postSubagentsUpdate()',
    '      syncHeldTurnRepostCheck()',
    '    }, HELD_TURN_REPOST_INTERVAL_MS)',
    "    if (typeof lifecycleState.heldTurnRepostCheck.unref === 'function') lifecycleState.heldTurnRepostCheck.unref()",
    '  }',
    '  function forgetSubagent(id: string): void {',
    '    lifecycleState.active.delete(id)',
    '    lifecycleState.exited?.delete(id)',
    '    subagentDetails.delete(id)',
    '    nativeChatRosterChanged()',
    '    syncHeldTurnRepostCheck()',
    '  }',
    // Child exit may have no lead event; queued posts already read the live roster.
    '  function postSubagentsUpdate(): void {',
    "    if (!hasQueuedPost()) post('subagents_update')",
    '  }',
    // OMP lifecycle frames can invert or lose a terminal; its job list and child sessions know which children still run.
    '  function forgetFinishedOmpSubagents(ctx): boolean {',
    '    const live = new Set<unknown>()',
    '    try {',
    '      const running = ctx?.getAsyncJobSnapshot?.()?.running',
    '      if (!Array.isArray(running)) return false',
    // Older snapshots omit agentId, and workpool batch labels are not child ids.
    '      for (const job of running) {',
    "        if (job?.type !== 'task') continue",
    "        if (typeof job.agentId !== 'string') return false",
    '        live.add(job.agentId)',
    '      }',
    // Woken or resumed children run outside the root's jobs.
    '      const registry = pi.pi?.AgentRegistry?.global?.()',
    "      if (typeof registry?.get !== 'function') return false",
    '      for (const id of lifecycleState.active) {',
    '        const session = registry.get(id)?.session',
    '        if (session?.isStreaming === true || session?.hasPendingAsyncWork?.() === true) live.add(id)',
    '      }',
    '    } catch {',
    '      return false',
    '    }',
    '    let wasVisible = false',
    '    for (const id of lifecycleState.active) {',
    '      if (live.has(id)) continue',
    '      wasVisible ||= isVisibleSubagent(lifecycleState, id)',
    '      forgetSubagent(id)',
    '    }',
    '    return wasVisible',
    '  }',
    "  const readLabel = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined",
    '  lifecycleState.onEvent = (event: unknown, forcedStatus?: string): void => {',
    "    if (!event || typeof event !== 'object') return",
    '    const record = event as { id?: unknown; runId?: unknown; agent?: unknown; description?: unknown; workflowKey?: unknown; mode?: unknown; parentWorkflowRunId?: unknown; sessionFile?: unknown; session_file?: unknown; success?: unknown; state?: unknown }',
    "    const id = typeof record.id === 'string' && record.id ? record.id : typeof record.runId === 'string' ? record.runId : ''",
    '    const status = forcedStatus ?? (event as { status?: unknown }).status',
    '    if (!id) return',
    '    if (isOmpRuntime() && !lifecycleState.ownsPane) return',
    '    lifecycleState.lastChildEventAt = Date.now()',
    "    if (status === 'started') {",
    '      lifecycleState.active.add(id)',
    '      const transcriptPath = readSubagentTranscriptPath(record, id, pi?.pi ?? lifecycleState.ompPackage)',
    '      const existing = subagentDetails.get(id)',
    // Use labels/step keys because pi-subagents redacts task prompts; keys and OMP's named ids distinguish same-agent siblings.
    "      if (!existing) subagentDetails.set(id, { agentType: readLabel(record.agent), description: readLabel(record.description) ?? readLabel(record.workflowKey) ?? (isOmpRuntime() ? id : undefined), ...(transcriptPath ? { transcriptPath } : {}), startedAt: Date.now(), workflow: record.mode === 'workflow', parent: readLabel(record.parentWorkflowRunId), registration })",
    '      else if (transcriptPath) existing.transcriptPath = transcriptPath',
    '      nativeChatRosterChanged()',
    '      syncHeldTurnRepostCheck()',
    // Pi reopens only posted completions; earlier children must preserve the idle check.
    '      if (!isTurnInFlight() && (isOmpRuntime() || lifecycleState.runGeneration === 0 || lifecycleState.completionPostedGeneration === lifecycleState.runGeneration)) {',
    '        lifecycleState.waiting = true',
    '        lifecycleState.completionPostedGeneration = -1',
    '      }',
    // Only pi-subagents async starts are known detached work; an OMP lifecycle start may be a child of the cancelled turn.
    "      post('agent_start', forcedStatus === 'started' ? { subagent_started: true } : {})",
    '      return',
    '    }',
    "    if (status !== 'completed' && status !== 'failed' && status !== 'aborted') return",
    '    let wasVisible = isVisibleSubagent(lifecycleState, id)',
    // pi-subagents reports failed and stopped async children as complete with success false; an exited runner may already be pruned.
    "    if (nativeChatUi) nativeChatEndings.set(id, status !== 'completed' || record.success !== false ? status : record.state === 'stopped' || record.state === 'paused' ? 'aborted' : 'failed')",
    '    forgetSubagent(id)',
    // Reload loses old runner-exit delivery; finishing their parent must retire those children.
    '    for (const [childId, detail] of subagentDetails) {',
    '      if (detail.parent !== id || detail.registration === registration) continue',
    '      wasVisible ||= isVisibleSubagent(lifecycleState, childId)',
    '      forgetSubagent(childId)',
    '    }',
    '    if (lifecycleState.waiting && postAgentEndOnce()) return',
    '    if (wasVisible) postSubagentsUpdate()',
    '  }',
    // Awaited workflow children publish only runner exit, never async-complete.
    '  lifecycleState.onRunnerExitSettled = (): void => {',
    '    if (lifecycleState.waiting) postAgentEndOnce()',
    '  }',
    '  lifecycleState.onRunnerExit = (event: unknown): void => {',
    "    const runId = event && typeof event === 'object' ? (event as { runId?: unknown }).runId : undefined",
    "    if (typeof runId !== 'string' || !lifecycleState.active.has(runId)) return",
    '    lifecycleState.lastChildEventAt = Date.now()',
    '    if (!lifecycleState.exited) lifecycleState.exited = new Set<string>()',
    '    const wasVisible = isVisibleSubagent(lifecycleState, runId)',
    '    lifecycleState.exited.add(runId)',
    '    nativeChatRosterChanged()',
    '    if (wasVisible) postSubagentsUpdate()',
    '    if (!lifecycleState.waiting) return',
    '    clearRunnerExitCheck()',
    '    lifecycleState.runnerExitCheck = setTimeout(() => {',
    '      lifecycleState.runnerExitCheck = null',
    '      lifecycleState.onRunnerExitSettled?.()',
    '    }, RUNNER_EXIT_GRACE_MS)',
    "    if (typeof lifecycleState.runnerExitCheck.unref === 'function') lifecycleState.runnerExitCheck.unref()",
    '  }'
  ]
}
