import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'

export function nativeCandidateLines(kind: PiAgentKind): string[] {
  return [
    'function captureNativeChatUi(ctx): void {',
    '  if (process.env.ORCA_STRUCTURED_SESSION && !isOmpRuntime()) nativeChatUi = ctx?.ui ?? null',
    ...(kind === 'pi'
      ? [
          '  if (nativeChatUi && subagentRoster) {',
          '    nativeChatLastLive = subagentRoster.nativeLive ?? new Set<string>()',
          '    indexNativeCandidates(subagentRoster)',
          '  }'
        ]
      : []),
    '}',
    ...(kind === 'pi' ? candidateUpdates() : [])
  ]
}

function candidateUpdates(): string[] {
  return [
    'function indexNativeCandidates(roster: SubagentRoster): void {',
    '  const candidates = new Set<string>()',
    '  for (const id of roster.active) {',
    '    if (isVisibleSubagent(roster, id) && isNativeChatSubagentId(id)) candidates.add(id)',
    '  }',
    '  roster.nativeCandidates = candidates',
    '}',
    // Only the entry cap rules out later rows. A smaller row can still fill a byte-budget hole.
    'function addNativeCandidate(roster: SubagentRoster, id: string): void {',
    '  const candidates = roster.nativeCandidates',
    '  if (!candidates || candidates.has(id) || !isVisibleSubagent(roster, id) || !isNativeChatSubagentId(id)) return',
    '  candidates.add(id)',
    '  if (nativeChatLastLive.size < NATIVE_CHAT_ROSTER_MAX_ENTRIES) nativeChatRosterChanged()',
    '}',
    'function removeNativeCandidate(roster: SubagentRoster, id: string): void {',
    '  if (roster.nativeCandidates?.delete(id) && (!roster.nativeLive || nativeChatLastLive.has(id))) nativeChatRosterChanged()',
    '}',
    'function clearNativeCandidates(roster: SubagentRoster): void {',
    '  if (roster.nativeCandidates?.size) nativeChatRosterChanged()',
    '  roster.nativeCandidates?.clear()',
    '}'
  ]
}
