import { createHash } from 'node:crypto'
import { ANTIGRAVITY_INDEX_MAX_BYTES } from './session-scanner-antigravity-metadata'
import { parseJsonObject } from '../../parsing/session-json-object'
import { normalizeTitleText } from '../../parsing/session-scanner-text-normalization'
import { orderingTimestampMs, timestampMs } from '../../parsing/session-record-time'

const HISTORY_MATCH_WINDOW_MS = 2_000

export type AntigravityHistoryEntry = {
  timestampMs: number
  workspace: string
}

export type AntigravityHistoryIndex = {
  byPrompt: Map<string, AntigravityHistoryEntry[]>
  byId: Map<string, string | null>
  /** True when history.jsonl contains legacy rows with prompt+timestamp+workspace but no conversationId. */
  hasPromptOnlyEntries: boolean
}

// 32 MiB fits all three local Antigravity roots at near-limit size without sibling thrashing.
export const ANTIGRAVITY_WORKSPACE_INDEX_BUDGET_BYTES = 32 * 1024 * 1024
const MIN_WORKSPACE_INDEX_ENTRY_BYTES = 256

export function estimateAntigravityWorkspaceIndexBytes(index: {
  byId: ReadonlyMap<string, string | null>
  workspaceUriPathById: ReadonlyMap<string, string | null>
  titleById?: ReadonlyMap<string, string>
  byPrompt: ReadonlyMap<string, readonly AntigravityHistoryEntry[]>
}): number {
  let bytes = MIN_WORKSPACE_INDEX_ENTRY_BYTES
  // Charge each unique workspace string once (shared paths share one string reference in V8).
  const seenWorkspaces = new Set<string>()
  const chargeWorkspace = (cwd: string | null): void => {
    if (cwd && !seenWorkspaces.has(cwd)) {
      seenWorkspaces.add(cwd)
      bytes += cwd.length * 2 + 32
    }
  }
  for (const [id, cwd] of index.byId) {
    bytes += id.length * 2 + 64
    chargeWorkspace(cwd)
  }
  for (const [id, cwd] of index.workspaceUriPathById) {
    bytes += id.length * 2 + 64
    chargeWorkspace(cwd)
  }
  if (index.titleById) {
    for (const [id, title] of index.titleById) {
      bytes += (id.length + title.length) * 2 + 96
    }
  }
  for (const [hash, entries] of index.byPrompt) {
    bytes += hash.length * 2 + 64
    for (const entry of entries) {
      bytes += 48
      chargeWorkspace(entry.workspace)
    }
  }
  return bytes
}

export function indexAntigravityHistory(content: string | null): AntigravityHistoryIndex {
  const index: AntigravityHistoryIndex = {
    byPrompt: new Map(),
    byId: new Map(),
    hasPromptOnlyEntries: false
  }
  if (content && Buffer.byteLength(content) > ANTIGRAVITY_INDEX_MAX_BYTES) {
    return index
  }
  const internedWorkspaces = new Map<string, string>()
  for (const line of content?.split(/\r?\n/).slice(-10_000) ?? []) {
    const record = parseJsonObject(line)
    const rawWorkspace = typeof record?.workspace === 'string' ? record.workspace.trim() : ''
    const entryTimestampMs = orderingTimestampMs(record?.timestamp)
    const id = typeof record?.conversationId === 'string' ? record.conversationId : null
    if (!rawWorkspace || rawWorkspace.length > 4096 || !Number.isFinite(entryTimestampMs)) {
      continue
    }
    const workspace = internedWorkspaces.get(rawWorkspace) ?? rawWorkspace
    internedWorkspaces.set(rawWorkspace, workspace)
    if (id) {
      if (!index.byId.has(id)) {
        index.byId.set(id, workspace)
      } else if (index.byId.get(id) !== workspace) {
        index.byId.set(id, null)
      }
      // Keep ID-bearing rows out of byPrompt so another conversation cannot match them by prompt.
      continue
    }
    const promptHash = antigravityHistoryPromptHash(record?.display)
    if (!promptHash) {
      continue
    }
    index.hasPromptOnlyEntries = true
    const entries = index.byPrompt.get(promptHash) ?? []
    entries.push({ timestampMs: entryTimestampMs, workspace })
    index.byPrompt.set(promptHash, entries)
  }
  // Sort multi-entry buckets once so prompt-window lookup stays O(log M) even on repeated prompts.
  for (const entries of index.byPrompt.values()) {
    if (entries.length > 1) {
      entries.sort((left, right) => left.timestampMs - right.timestampMs)
    }
  }
  return index
}

export function antigravityHistoryPromptHash(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 4096) {
    return null
  }
  const prompt = normalizeTitleText(value)
  return prompt && !prompt.endsWith('...')
    ? createHash('sha256').update(prompt).digest('hex')
    : null
}

/** Binary-search a timestamp-sorted prompt bucket for a unique workspace within ±2s. */
export function findAntigravityPromptBucketWorkspace(
  opening: { hash: string; timestamp: string | null } | undefined,
  byPrompt: ReadonlyMap<string, readonly AntigravityHistoryEntry[]>
): string | null {
  const promptTimestampMs = timestampMs(opening?.timestamp)
  // Titles, createdAt and rolling previews cannot identify the original prompt.
  if (!opening || !Number.isFinite(promptTimestampMs)) {
    return null
  }
  const entries = byPrompt.get(opening.hash)
  if (!entries || entries.length === 0) {
    return null
  }
  const minTime = promptTimestampMs - HISTORY_MATCH_WINDOW_MS
  const maxTime = promptTimestampMs + HISTORY_MATCH_WINDOW_MS
  let lo = 0
  let hi = entries.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (entries[mid]!.timestampMs < minTime) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  const first = entries[lo]
  if (!first || first.timestampMs > maxTime) {
    return null
  }
  // Prompt hash and timestamp proximity identify a workspace only when one history row matches.
  const second = entries[lo + 1]
  return second && second.timestampMs <= maxTime ? null : first.workspace
}

export function findAntigravityIndexedWorkspace(
  session: {
    sessionId: string
    antigravityOpeningPrompt?: { hash: string; timestamp: string | null }
  },
  index: {
    byId: ReadonlyMap<string, string | null>
    byPrompt: ReadonlyMap<string, readonly AntigravityHistoryEntry[]>
    workspaceUriPathById: ReadonlyMap<string, string | null>
  }
): string | null {
  if (index.byId.has(session.sessionId)) {
    // Null means the recorded paths conflict (e.g. resumed from another folder); fall back to WorkspaceURIs.
    return (
      index.byId.get(session.sessionId) ?? index.workspaceUriPathById.get(session.sessionId) ?? null
    )
  }
  // WorkspaceURIs paths are last because they are not canonicalized (/tmp vs /private/tmp).
  return (
    findAntigravityPromptBucketWorkspace(session.antigravityOpeningPrompt, index.byPrompt) ??
    index.workspaceUriPathById.get(session.sessionId) ??
    null
  )
}
