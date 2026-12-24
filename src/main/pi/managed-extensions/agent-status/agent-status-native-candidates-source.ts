import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'
import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  AGENT_TYPE_MAX_LENGTH
} from '../../../../shared/agent-status/contracts/agent-status-field-normalization'

export const nativeWindowType =
  'type NativeChatWindow = { rows: string[]; ids: Set<string>; sizes: number[]; tail?: string; remaining?: SetIterator<string> }'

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
    '    const window = subagentRoster ? buildNativeWindow(subagentRoster) : null',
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
    '      for (const id of nextLive) {',
    '        const detail = subagentRoster.details?.get(id)',
    '        if (detail) detail.nativePublished = true',
    '      }',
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
    '  const bytes = (window.sizes.at(-1) ?? SUBAGENTS_FIELD_BYTES) + rowBytes',
    '  if (bytes > NATIVE_CHAT_SUBAGENTS_BUDGET_BYTES) return false',
    '  window.sizes.push(bytes)',
    '  window.rows.push(rowJson)',
    '  window.ids.add(id)',
    '  return true',
    '}',
    'function buildNativeWindow(roster: SubagentRoster): NativeChatWindow {',
    '  const window: NativeChatWindow = roster.nativeWindow ?? { rows: [], ids: new Set<string>(), sizes: [] }',
    '  if (roster.nativeWindow && !window.remaining) return window',
    '  for (const id of window.remaining ?? roster.nativeCandidates ?? []) {',
    '    appendNativeWindowRow(roster, window, id)',
    '    if (window.rows.length >= NATIVE_CHAT_ROSTER_MAX_ENTRIES) break',
    '  }',
    '  window.remaining = undefined',
    '  return roster.nativeWindow ??= window',
    '}',
    'function indexNativeCandidates(roster: SubagentRoster): void {',
    '  const prev = roster.nativeCandidates',
    '  const candidates = new Set<string>()',
    '  const order = prev?.values()',
    '  let unchanged = !roster.nativeWindow || !!roster.nativeWindow.sizes',
    '  for (const id of roster.active) {',
    '    if (!isVisibleSubagent(roster, id) || !isNativeChatSubagentId(id)) continue',
    '    candidates.add(id)',
    '    unchanged &&= order?.next().value === id',
    '  }',
    '  if (unchanged && prev?.size === candidates.size) return',
    '  roster.nativeCandidates = candidates',
    '  roster.nativeWindow = null',
    '  if (candidates.size || roster.nativeLive?.size) roster.nativeDirty = true',
    '}',
    // Fit-check only the appended row against a kept window so byte-limited rosters skip rejected siblings.
    'function addNativeCandidate(roster: SubagentRoster, id: string): void {',
    '  const candidates = roster.nativeCandidates',
    '  if (!candidates || candidates.has(id) || !isVisibleSubagent(roster, id) || !isNativeChatSubagentId(id)) return',
    '  candidates.add(id)',
    '  const window = roster.nativeWindow',
    '  if (window) {',
    '    if (window.remaining) return',
    '    window.tail = id',
    '    if (!appendNativeWindowRow(roster, window, id)) return',
    '  }',
    '  roster.nativeDirty = true',
    '  nativeChatRosterChanged()',
    '}',
    'function removeNativeCandidate(roster: SubagentRoster, id: string): void {',
    '  const candidates = roster.nativeCandidates',
    '  if (!candidates?.has(id)) return',
    '  const window = roster.nativeWindow',
    '  if (!window?.ids.has(id)) return void candidates.delete(id)',
    '  if (window.ids.values().next().value === id) roster.nativeWindow = null',
    '  else {',
    '    const ids = [...window.ids]',
    '    const index = ids.indexOf(id)',
    '    window.rows.length = window.sizes.length = index',
    '    window.ids = new Set(ids.slice(0, index))',
    // A live iterator skips subsequent removals and includes starts before the queued flush.
    '    if (window.tail !== id) {',
    '      window.tail = undefined',
    '      window.remaining = candidates.values()',
    '      for (const candidate of window.remaining) if (candidate === id) break',
    '    }',
    '  }',
    '  candidates.delete(id)',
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
