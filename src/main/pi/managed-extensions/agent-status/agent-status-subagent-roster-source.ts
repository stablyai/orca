// Hold Pi completion until its observed subagents finish.

import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'
import {
  nativeCandidateLines,
  nativeChatCommitLines,
  nativeChatFlushLines,
  nativeWindowType
} from './agent-status-native-candidates-source'
import { runTimers, runnerExitHandlers } from './agent-status-subagent-timers-source'
import { HOOK_REQUEST_MAX_BYTES } from '../../../../shared/agent-hook-listener/request-body'
import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  AGENT_TYPE_MAX_LENGTH
} from '../../../../shared/agent-status/contracts/agent-status-field-normalization'
import { AGENT_SUBAGENT_ID_MAX_LENGTH } from '../../../../shared/agent-status/contracts/agent-status-subagent-snapshot'

export const PI_NATIVE_CHAT_SUBAGENTS_STATUS_KEY = 'orca-subagents'
export const PI_CHILD_WORK_ROSTER_MAX_BYTES = 256 * 1024
export const PI_CHILD_WORK_ROSTER_MAX_ENTRIES = 256
export const PI_CHILD_WORK_COMMAND_ID_PREFIX = 'command:'
// Reserve enough bytes for 256 valid non-surrogate 64-char UTF-8 endings (`"id":"completed",`).
const PI_NATIVE_CHAT_ENDED_RESERVE_BYTES =
  PI_CHILD_WORK_ROSTER_MAX_ENTRIES * (AGENT_SUBAGENT_ID_MAX_LENGTH * 3 + 16) + 16

// Build retried/coalesced posts from the roster live at delivery.
export function getPiSubagentSnapshotSourceLines(kind: PiAgentKind = 'pi'): string[] {
  return [
    `type SubagentDetail = { agentType?: string; description?: string; startedAt: number; workflow?: boolean; parent?: string; registration?: object${kind === 'pi' ? '; exitDeadline?: number; nativePublished?: boolean' : ''} }`,
    ...(kind === 'pi' ? [nativeWindowType] : []),
    `type SubagentRoster = { active: Set<string>;${kind === 'pi' ? ' shutdownOwner?: SubagentRoster["onEvent"]; detachFallback?: () => void; nativeCandidates?: Set<string>; nativeLive?: Set<string>; nativeWindow?: NativeChatWindow | null; nativePublishedText?: string; nativeDirty?: boolean;' : ''} exited?: Set<string>; details?: Map<string, SubagentDetail>; waiting: boolean; ownsPane?: boolean; runGeneration?: number; endedRunGeneration?: number; completionPostedGeneration?: number; parked?: Map<string, Map<string, SubagentDetail>>; onEvent?: (event: unknown, forcedStatus?: string) => void; listener?: (event: unknown) => void; onRunnerExit?: (event: unknown) => void; runnerExitListener?: (event: unknown) => void; runnerExitCheck?: ReturnType<typeof setTimeout> | null; onRunnerExitSettled?: () => void; heldTurnRepostCheck?: ReturnType<typeof setTimeout> | null; lastChildEventAt?: number }`,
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
    'function namedByType(event: unknown): unknown {',
    "  if (!event || typeof event !== 'object') return event",
    '  const { type } = event as { type?: unknown }',
    "  return typeof type === 'string' ? { ...event, agent: type } : event",
    '}',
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
    // Payload truncation must not discard active children from ownership tracking.
    kind === 'pi'
      ? 'function subagentPayload(byteBudget: number): Record<string, unknown> {'
      : 'function subagentPayload(byteBudget: number, maxEntries = Infinity, idFilter?: (id: string) => boolean): Record<string, unknown> {',
    '  if (!subagentRoster) return {}',
    '  const subagents: Record<string, unknown>[] = []',
    '  let bytes = SUBAGENTS_FIELD_BYTES',
    ...(kind === 'pi'
      ? [
          '  for (const id of subagentRoster.active) {',
          '    if (!isVisibleSubagent(subagentRoster, id)) continue'
        ]
      : [
          '  for (const id of subagentRoster.active) {',
          '    if (subagents.length >= maxEntries) break',
          '    if (!isVisibleSubagent(subagentRoster, id)) continue',
          '    if (idFilter && !idFilter(id)) continue'
        ]),
    '    const detail = subagentRoster.details?.get(id)',
    `    const agentType = subagentPreview(detail?.agentType, ${AGENT_TYPE_MAX_LENGTH})`,
    `    const description = subagentPreview(detail?.description, ${AGENT_STATUS_TOOL_INPUT_MAX_LENGTH})`,
    "    const subagent = { id, state: 'working', startedAt: detail?.startedAt ?? 0, ...(agentType ? { agentType } : {}), ...(description ? { description } : {}) }",
    '    const rowBytes = Buffer.byteLength(JSON.stringify(subagent)) + (subagents.length > 0 ? 1 : 0)',
    '    if (bytes + rowBytes > byteBudget) continue',
    '    bytes += rowBytes',
    '    subagents.push(subagent)',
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
    ...nativeCandidateLines(kind),
    // Keep native chat frames within host byte/entry caps; prioritize settling previously published ids.
    'function nativeChatRosterChanged(): void {',
    '  if (!nativeChatUi || nativeChatPublishQueued) return',
    '  nativeChatPublishQueued = true',
    '  void Promise.resolve().then(() => {',
    '    nativeChatPublishQueued = false',
    '    const pendingEndings = new Map(nativeChatEndings)',
    '    nativeChatEndings.clear()',
    ...nativeChatFlushLines(kind),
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
    ...nativeChatCommitLines(kind),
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
export function getPiSubagentRosterSetupSourceLines(kind: PiAgentKind, managed = true): string[] {
  return [
    '  const piEventBus = (pi as { events?: { __orcaPiSubagents?: SubagentRoster; __orcaPiSubagentsHeard?: boolean; __orcaPiRunnerExitsHeard?: boolean; on?: (name: string, handler: (event: unknown) => void) => void } }).events',
    kind === 'pi'
      ? '  const runStateHome: { __orcaPiSubagents?: SubagentRoster } | undefined = isOmpRuntime() ? piEventBus : (globalThis as { __orcaPiSubagents?: SubagentRoster })'
      : '  const runStateHome: { __orcaPiSubagents?: SubagentRoster } | undefined = piEventBus',
    // Adopt older in-process rosters with their existing subscriptions.
    '  const busRoster = piEventBus?.__orcaPiSubagents',
    '  const lifecycleState: SubagentRoster = busRoster ?? runStateHome?.__orcaPiSubagents ?? { active: new Set<string>(), waiting: false }',
    ...(managed
      ? []
      : [
          // Older managed extensions retain their callback after their subscriptions are retired.
          "  pi.on('session_shutdown', () => { lifecycleState.shutdownOwner = lifecycleState.onEvent; delete lifecycleState.detachFallback })",
          '  if (lifecycleState.onEvent && lifecycleState.onEvent !== lifecycleState.shutdownOwner) return'
        ]),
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
    // Distinguish children observed here from those inherited through reload.
    '  const registration = {}',
    '  function resetSubagentRoster(): void {',
    '    clearRunnerExitCheck()',
    ...(managed ? ['    clearHeldTurnRepostCheck()'] : []),
    ...(kind === 'pi' ? ['    clearNativeCandidates(lifecycleState)'] : []),
    '    lifecycleState.active.clear()',
    '    lifecycleState.exited?.clear()',
    '    subagentDetails.clear()',
    ...(kind === 'pi' ? ['    inheritedChildren.clear()'] : []),
    '    lifecycleState.waiting = false',
    ...(kind === 'pi' ? [] : ['    nativeChatRosterChanged()']),
    '  }',
    ...(kind === 'pi'
      ? ['  delete lifecycleState.shutdownOwner', '  lifecycleState.detachFallback?.()']
      : []),
    ...(managed ? managedSubscriptions() : [])
  ]
}

function managedSubscriptions(): string[] {
  return [
    // Replaced Pi registrations lose their subscriptions; subscribe once per bus.
    '  if (ownsPaneRoster && piEventBus?.on && !piEventBus.__orcaPiSubagentsHeard && !busRoster?.listener) {',
    '    piEventBus.__orcaPiSubagentsHeard = true',
    "    piEventBus.on('task:subagent:lifecycle', (event: unknown) => lifecycleState.onEvent?.(event))",
    "    piEventBus.on('subagent:async-started', (event: unknown) => lifecycleState.onEvent?.(event, 'started'))",
    "    piEventBus.on('subagent:async-complete', (event: unknown) => lifecycleState.onEvent?.(event, 'completed'))",
    // `subagents:*` events name the agent in `type` and report stopped runs as failed.
    "    piEventBus.on('subagents:started', (event: unknown) => lifecycleState.onEvent?.(namedByType(event), 'started'))",
    "    piEventBus.on('subagents:completed', (event: unknown) => lifecycleState.onEvent?.(namedByType(event), 'completed'))",
    "    piEventBus.on('subagents:failed', (event: unknown) => lifecycleState.onEvent?.(namedByType(event), (event as { status?: unknown } | null)?.status === 'failed' || (event as { status?: unknown } | null)?.status === 'error' ? 'failed' : 'aborted'))",
    '  }',
    '  if (ownsPaneRoster && piEventBus?.on && !piEventBus.__orcaPiRunnerExitsHeard && !busRoster?.runnerExitListener) {',
    '    piEventBus.__orcaPiRunnerExitsHeard = true',
    "    piEventBus.on('subagent:process-terminal', (event: unknown) => lifecycleState.onRunnerExit?.(event))",
    '  }'
  ]
}

export const drainExitedSubagentsLine =
  '    for (const id of lifecycleState.exited ?? []) forgetSubagent(id)'

function managedStatusUpdates(): string[] {
  return [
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
    '  }'
  ]
}

export function getPiSubagentRosterEventSourceLines(kind: PiAgentKind, managed = true): string[] {
  const statusOnly = (...lines: string[]): string[] => (managed ? lines : [])
  const piOnly = (...lines: string[]): string[] => (kind === 'pi' ? lines : [])
  return [
    ...runTimers(kind, statusOnly),
    ...piOnly(
      '  const inheritedChildren = new Map<string, Set<string>>()',
      '  function indexInheritedChildren(): void {',
      '    for (const [id, detail] of subagentDetails) {',
      '      if (!detail.parent || detail.registration === registration) continue',
      '      const children = inheritedChildren.get(detail.parent)',
      '      if (children) children.add(id)',
      '      else inheritedChildren.set(detail.parent, new Set([id]))',
      '    }',
      '  }',
      '  indexInheritedChildren()'
    ),
    '  function forgetSubagent(id: string): void {',
    ...piOnly('    removeNativeCandidate(lifecycleState, id)'),
    '    lifecycleState.active.delete(id)',
    '    lifecycleState.exited?.delete(id)',
    ...piOnly(
      '    if (!lifecycleState.exited?.size && lifecycleState.runnerExitCheck != null) clearRunnerExitCheck()',
      '    const parent = subagentDetails.get(id)?.parent',
      '    if (parent) {',
      '      const children = inheritedChildren.get(parent)',
      '      if (children?.delete(id) && !children.size) inheritedChildren.delete(parent)',
      '    }'
    ),
    '    subagentDetails.delete(id)',
    ...(kind === 'pi' ? [] : ['    nativeChatRosterChanged()']),
    ...statusOnly('    syncHeldTurnRepostCheck()'),
    '  }',
    ...(managed ? managedStatusUpdates() : []),
    "  const readLabel = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value : undefined",
    '  lifecycleState.onEvent = (event: unknown, forcedStatus?: string): void => {',
    "    if (!event || typeof event !== 'object') return",
    '    const record = event as { id?: unknown; runId?: unknown; agent?: unknown; description?: unknown; workflowKey?: unknown; mode?: unknown; parentWorkflowRunId?: unknown; success?: unknown; state?: unknown }',
    "    const id = typeof record.id === 'string' && record.id ? record.id : typeof record.runId === 'string' ? record.runId : ''",
    '    const status = forcedStatus ?? (event as { status?: unknown }).status',
    '    if (!id) return',
    ...statusOnly('    if (isOmpRuntime() && !lifecycleState.ownsPane) return'),
    ...statusOnly('    lifecycleState.lastChildEventAt = Date.now()'),
    "    if (status === 'started') {",
    '      lifecycleState.active.add(id)',
    // Use labels/step keys because pi-subagents redacts task prompts; keys and OMP's named ids distinguish same-agent siblings.
    `      if (!subagentDetails.has(id)) subagentDetails.set(id, { ${kind === 'pi' ? 'nativePublished: false, ' : ''}agentType: readLabel(record.agent), description: readLabel(record.description) ?? readLabel(record.workflowKey) ?? (isOmpRuntime() ? id : undefined), startedAt: Date.now(), workflow: record.mode === 'workflow', parent: readLabel(record.parentWorkflowRunId), registration })`,
    kind === 'pi'
      ? '      addNativeCandidate(lifecycleState, id)'
      : '      nativeChatRosterChanged()',
    ...statusOnly(
      '      syncHeldTurnRepostCheck()',
      // Pi reopens only posted completions; earlier children must preserve the idle check.
      '      if (!isTurnInFlight() && (isOmpRuntime() || lifecycleState.runGeneration === 0 || lifecycleState.completionPostedGeneration === lifecycleState.runGeneration)) {',
      '        lifecycleState.waiting = true',
      '        lifecycleState.completionPostedGeneration = -1',
      '      }',
      // Only pi-subagents async starts are known detached work; an OMP lifecycle start may be a child of the cancelled turn.
      "      post('agent_start', forcedStatus === 'started' ? { subagent_started: true } : {})"
    ),
    '      return',
    '    }',
    "    if (status !== 'completed' && status !== 'failed' && status !== 'aborted') return",
    ...statusOnly('    let wasVisible = isVisibleSubagent(lifecycleState, id)'),
    // pi-subagents reports failed and stopped async children as complete with success false; an exited runner may already be pruned.
    ...piOnly(
      '    const detail = subagentDetails.get(id)',
      '    const outsideWindow = detail?.nativePublished === false && !lifecycleState.nativeLive?.has(id)'
    ),
    `    if (${kind === 'pi' ? '(nativeChatUi || lifecycleState.nativeLive?.has(id)) && !detail?.workflow && !outsideWindow' : 'nativeChatUi'}) nativeChatEndings.set(id, status !== 'completed' || record.success !== false ? status : record.state === 'stopped' || record.state === 'paused' ? 'aborted' : 'failed')`,
    ...piOnly('    if (nativeChatEndings.has(id)) nativeChatRosterChanged()'),
    '    forgetSubagent(id)',
    // Reload loses old runner-exit delivery; finishing their parent must retire those children.
    ...(kind === 'pi'
      ? ['    for (const childId of inheritedChildren.get(id) ?? []) {']
      : [
          '    for (const [childId, detail] of subagentDetails) {',
          '      if (detail.parent !== id || detail.registration === registration) continue'
        ]),
    ...statusOnly('      wasVisible ||= isVisibleSubagent(lifecycleState, childId)'),
    '      forgetSubagent(childId)',
    '    }',
    ...(managed
      ? [
          '    if (lifecycleState.waiting && postAgentEndOnce()) return',
          '    if (wasVisible) postSubagentsUpdate()'
        ]
      : ['    clearRunnerExitCheck()', drainExitedSubagentsLine]),
    '  }',
    ...runnerExitHandlers(kind, statusOnly),
    // Exited child runners retain ownership through their grace period.
    '  function isHeldByChildren(): boolean {',
    '    return lifecycleState.active.size > 0',
    '  }',
    ''
  ]
}
