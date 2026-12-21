import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'
import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  AGENT_TYPE_MAX_LENGTH
} from '../../../../shared/agent-status/contracts/agent-status-field-normalization'

export function nativeChatFlushLines(kind: PiAgentKind): string[] {
  if (kind !== 'pi') {
    return [
      '    const subagents = (subagentPayload(NATIVE_CHAT_SUBAGENTS_BUDGET_BYTES, NATIVE_CHAT_ROSTER_MAX_ENTRIES, isNativeChatSubagentId).subagents as { id: string }[] | undefined) ?? []',
      '    const nextLive = new Set(subagents.map((row) => row.id))',
      '    const baseText = JSON.stringify({ subagents })'
    ]
  }
  return [
    '    if (subagentRoster && !subagentRoster.nativeDirty && pendingEndings.size === 0) return',
    '    const window = subagentRoster ? (subagentRoster.nativeWindow ??= buildNativeWindow(subagentRoster)) : null',
    '    const rows = window?.rows ?? []',
    '    const nextLive = new Set(window?.ids ?? [])',
    '    if (subagentRoster && rows.length === 0) subagentRoster.nativeWindow = null',
    "    const baseText = '{\"subagents\":[' + rows.join(',') + ']}'"
  ]
}

export function nativeChatCommitLines(kind: PiAgentKind): string[] {
  if (kind !== 'pi') {
    return [
      '    const text = endedEntries.length > 0 ? JSON.stringify({ subagents, ended: Object.fromEntries(endedEntries) }) : baseText',
      '    if (text === nativeChatRosterText) return',
      '    nativeChatLastLive = nextLive'
    ]
  }
  return [
    "    const text = endedEntries.length > 0 ? '{\"subagents\":[' + rows.join(',') + '],\"ended\":' + JSON.stringify(Object.fromEntries(endedEntries)) + '}' : baseText",
    '    if (subagentRoster) subagentRoster.nativeDirty = false',
    '    if (text === (subagentRoster?.nativePublishedText ?? nativeChatRosterText)) return',
    '    nativeChatLastLive = nextLive',
    '    if (subagentRoster) {',
    '      subagentRoster.nativeLive = nextLive',
    '      subagentRoster.nativePublishedText = text',
    '    }'
  ]
}

export function nativeCandidateLines(kind: PiAgentKind): string[] {
  return [
    'function captureNativeChatUi(ctx): void {',
    '  if (process.env.ORCA_STRUCTURED_SESSION && !isOmpRuntime()) nativeChatUi = ctx?.ui ?? null',
    ...(kind === 'pi'
      ? [
          '  if (nativeChatUi && subagentRoster) {',
          '    nativeChatLastLive = subagentRoster.nativeLive ?? new Set<string>()',
          "    nativeChatRosterText = subagentRoster.nativePublishedText ?? ''",
          '    indexNativeCandidates(subagentRoster)',
          '    if (subagentRoster.nativeDirty || nativeChatEndings.size > 0) nativeChatRosterChanged()',
          '  }'
        ]
      : []),
    '}',
    ...(kind === 'pi' ? candidateUpdates() : [])
  ]
}

function candidateUpdates(): string[] {
  return [
    'function appendNativeWindowRow(roster: SubagentRoster, window: NativeChatWindow, id: string): boolean {',
    '  if (window.rows.length >= NATIVE_CHAT_ROSTER_MAX_ENTRIES) return false',
    '  const detail = roster.details?.get(id)',
    `  const agentType = subagentPreview(detail?.agentType, ${AGENT_TYPE_MAX_LENGTH})`,
    `  const description = subagentPreview(detail?.description, ${AGENT_STATUS_TOOL_INPUT_MAX_LENGTH})`,
    "  const rowJson = JSON.stringify({ id, state: 'working', startedAt: detail?.startedAt ?? 0, ...(agentType ? { agentType } : {}), ...(description ? { description } : {}) })",
    '  const rowBytes = Buffer.byteLength(rowJson) + (window.rows.length > 0 ? 1 : 0)',
    '  if (window.bytes + rowBytes > NATIVE_CHAT_SUBAGENTS_BUDGET_BYTES) return false',
    '  window.bytes += rowBytes',
    '  window.rows.push(rowJson)',
    '  window.ids.add(id)',
    '  if (detail) detail.nativePublished = true',
    '  return true',
    '}',
    'function buildNativeWindow(roster: SubagentRoster): NativeChatWindow {',
    '  const window: NativeChatWindow = { rows: [], ids: new Set<string>(), bytes: SUBAGENTS_FIELD_BYTES }',
    '  for (const id of roster.nativeCandidates ?? []) {',
    '    appendNativeWindowRow(roster, window, id)',
    '    if (window.rows.length >= NATIVE_CHAT_ROSTER_MAX_ENTRIES) break',
    '  }',
    '  return window',
    '}',
    'function indexNativeCandidates(roster: SubagentRoster): void {',
    '  const prev = roster.nativeCandidates',
    '  const candidates = new Set<string>()',
    '  for (const id of roster.active) {',
    '    if (isVisibleSubagent(roster, id) && isNativeChatSubagentId(id)) candidates.add(id)',
    '  }',
    '  let changed = !prev || prev.size !== candidates.size',
    '  if (!changed) {',
    '    const prevIter = prev.values()',
    '    for (const id of candidates) {',
    '      if (prevIter.next().value !== id) {',
    '        changed = true',
    '        break',
    '      }',
    '    }',
    '  }',
    '  roster.nativeCandidates = candidates',
    '  if (!changed) return',
    '  roster.nativeWindow = null',
    '  if (candidates.size || roster.nativeLive?.size) roster.nativeDirty = true',
    '}',
    // Fit-check only the appended row against a kept window so byte-limited rosters skip rejected siblings.
    'function addNativeCandidate(roster: SubagentRoster, id: string): void {',
    '  const candidates = roster.nativeCandidates',
    '  if (!candidates || candidates.has(id) || !isVisibleSubagent(roster, id) || !isNativeChatSubagentId(id)) return',
    '  candidates.add(id)',
    '  if (roster.nativeWindow) {',
    '    if (!appendNativeWindowRow(roster, roster.nativeWindow, id)) return',
    '    roster.nativeDirty = true',
    '    nativeChatRosterChanged()',
    '    return',
    '  }',
    '  if ((roster.nativeLive?.size ?? 0) < NATIVE_CHAT_ROSTER_MAX_ENTRIES || roster.nativeDirty) {',
    '    roster.nativeDirty = true',
    '    nativeChatRosterChanged()',
    '  }',
    '}',
    'function removeNativeCandidate(roster: SubagentRoster, id: string): void {',
    '  if (!roster.nativeCandidates?.delete(id)) return',
    '  const wasVisible = roster.nativeWindow ? roster.nativeWindow.ids.has(id) || !!roster.nativeLive?.has(id) : !roster.nativeLive || roster.nativeLive.has(id)',
    '  if (!wasVisible) return',
    '  roster.nativeWindow = null',
    '  roster.nativeDirty = true',
    '  nativeChatRosterChanged()',
    '}',
    'function clearNativeCandidates(roster: SubagentRoster): void {',
    '  const hadVisible = !!roster.nativeCandidates?.size || !!roster.nativeLive?.size',
    '  roster.nativeCandidates?.clear()',
    '  roster.nativeWindow = null',
    '  if (!hadVisible) return',
    '  roster.nativeDirty = true',
    '  nativeChatRosterChanged()',
    '}'
  ]
}
