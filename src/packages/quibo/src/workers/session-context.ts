import type { HostAgent } from '../bridge/host-contract'

export const CONTEXT_WARN_TOKENS = 120_000
export const CONTEXT_HANDOFF_TOKENS = 150_000

export type ContextLevel = 'ok' | 'warn' | 'alert'
export type ContextUnknownReason =
  | 'unsupported'
  | 'no-session'
  | 'no-transcript'
  | 'no-usage'
  | 'compacted'

export type ContextReading =
  | {
      state: 'known'
      tokens: number
      /** Null when the session record does not state its window. */
      windowTokens: number | null
      level: ContextLevel
    }
  | { state: 'unknown'; reason: ContextUnknownReason }

export type ContextRuntime = 'claude' | 'codex'

export function contextRuntime(kind: string | null): ContextRuntime | null {
  return kind === 'claude' || kind === 'codex' ? kind : null
}

export type ContextThresholds = { warn: number; handoff: number }

/** Settings arrive as free text such as "120000" or "120k"; anything else keeps the default. */
export function contextThresholds(warn?: unknown, handoff?: unknown): ContextThresholds {
  const parse = (value: unknown, fallback: number) => {
    const match = /^(\d+(?:\.\d+)?)(k?)$/i.exec(String(value ?? '').replaceAll(/[\s,_]/g, ''))
    const tokens = match ? Number(match[1]) * (match[2] ? 1000 : 1) : 0
    return tokens > 0 ? tokens : fallback
  }
  const limit = parse(handoff, CONTEXT_HANDOFF_TOKENS)
  return { warn: Math.min(parse(warn, CONTEXT_WARN_TOKENS), limit), handoff: limit }
}

export function contextLevel(tokens: number, limits = contextThresholds()): ContextLevel {
  if (tokens >= limits.handoff) {
    return 'alert'
  }
  return tokens >= limits.warn ? 'warn' : 'ok'
}

type Entry = Record<string, unknown>

function isEntry(value: unknown): value is Entry {
  return typeof value === 'object' && value !== null
}

function record(value: unknown): Entry {
  return isEntry(value) ? value : {}
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function known(tokens: number, windowTokens: number | null): ContextReading {
  return { state: 'known', tokens, windowTokens, level: contextLevel(tokens) }
}

const COMPACTED: ContextReading = { state: 'unknown', reason: 'compacted' }

function readClaudeEntry(entry: Entry): ContextReading | null {
  // Subagent turns fill their own window, not the session's.
  if (entry.isSidechain === true) {
    return null
  }
  if (entry.subtype === 'compact_boundary' || entry.isCompactSummary === true) {
    return COMPACTED
  }
  if (entry.type !== 'assistant') {
    return null
  }
  const usage = record(record(entry.message).usage)
  // Everything the model read on that request is what fills the window.
  const tokens =
    count(usage.input_tokens) +
    count(usage.cache_creation_input_tokens) +
    count(usage.cache_read_input_tokens)
  // Synthetic error replies report zero usage.
  return tokens > 0 ? known(tokens, null) : null
}

function readCodexEntry(entry: Entry): ContextReading | null {
  const payload = record(entry.payload)
  if (entry.type === 'compacted' || payload.type === 'context_compacted') {
    return COMPACTED
  }
  if (payload.type !== 'token_count') {
    return null
  }
  const info = record(payload.info)
  // Codex counts cached input inside input_tokens.
  const tokens = count(record(info.last_token_usage).input_tokens)
  return tokens > 0 ? known(tokens, count(info.model_context_window) || null) : null
}

/** The newest line that says anything about the context decides. */
export function readSessionContext(runtime: ContextRuntime, jsonl: string): ContextReading {
  const read = runtime === 'claude' ? readClaudeEntry : readCodexEntry
  const lines = jsonl.split('\n')
  for (let index = lines.length - 1; index >= 0; index--) {
    let entry: unknown
    try {
      entry = JSON.parse(lines[index]!)
    } catch {
      // Blank, or still being written.
      continue
    }
    const reading = read(record(entry))
    if (reading) {
      return reading
    }
  }
  return { state: 'unknown', reason: 'no-usage' }
}

/** What a row was showing when its button was pressed. */
export type CompactTarget = { paneId: string; name: string; session: string | null }

/** Why the live agents no longer allow this row's `/compact`; null when they do. */
export function compactTargetError(
  agents: readonly HostAgent[],
  target: CompactTarget
): string | null {
  const agent = agents.find((candidate) => candidate.paneId === target.paneId)
  // Pane ids get reused, so the name and conversation must still be the row's.
  if (!agent || agent.name !== target.name || (agent.session?.value ?? null) !== target.session) {
    return 'That session is no longer in this pane'
  }
  return compactBlockedReason(agent)
}

/** Why `/compact` must not be typed into this session right now; null when it may. */
export function compactBlockedReason(agent: HostAgent): string | null {
  if (!contextRuntime(agent.kind)) {
    return 'Compact is only available for Claude and Codex sessions'
  }
  // Text sent to a blocked session could answer its prompt.
  if (!agent.alive || (agent.status !== 'idle' && agent.status !== 'done')) {
    return 'Compact is available when the session is idle'
  }
  return null
}
