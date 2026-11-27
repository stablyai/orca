import { normalizePromptField } from '../../../../../../shared/agent-status/contracts/agent-status-field-normalization'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { parsePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'

export type TerminalHandoffSubmissionReceipt = {
  paneKey: string
  ptyId: string
  observedAt: number
  prompt: string
}

type TerminalLayoutsByTabId = Readonly<
  Record<
    string,
    { readonly ptyIdsByLeafId?: Readonly<Record<string, string | undefined>> } | undefined
  >
>

const MAX_SUBMISSION_RECEIPTS = 64

const activeWatchCountByPaneKey = new Map<string, number>()
const receiptsByPaneKey = new Map<string, TerminalHandoffSubmissionReceipt>()
const listenersByPaneKey = new Map<string, Set<() => void>>()

export function isCodexPromptSubmission(
  entry: AgentStatusEntry | undefined
): entry is AgentStatusEntry & {
  agentType: 'codex'
  prompt: string
  observation: NonNullable<AgentStatusEntry['observation']>
} {
  const evidence = entry?.observation
  return (
    entry?.agentType === 'codex' &&
    !entry.restoredUnconfirmed &&
    evidence?.origin === 'hook' &&
    evidence.kind === 'transition' &&
    evidence.boundary === true &&
    typeof entry.prompt === 'string' &&
    entry.prompt.length > 0
  )
}

/** Scope submission receipt retention to an active opt-in handoff on `paneKey`. */
export function watchTerminalHandoffSubmissions(paneKey: string): () => void {
  activeWatchCountByPaneKey.set(paneKey, (activeWatchCountByPaneKey.get(paneKey) ?? 0) + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const remaining = (activeWatchCountByPaneKey.get(paneKey) ?? 0) - 1
    if (remaining > 0) {
      activeWatchCountByPaneKey.set(paneKey, remaining)
      return
    }
    activeWatchCountByPaneKey.delete(paneKey)
    receiptsByPaneKey.delete(paneKey)
  }
}

export function extractTerminalHandoffSubmission(
  terminalLayoutsByTabId: TerminalLayoutsByTabId,
  entry: AgentStatusEntry
): TerminalHandoffSubmissionReceipt | null {
  if (!activeWatchCountByPaneKey.has(entry.paneKey) || !isCodexPromptSubmission(entry)) {
    return null
  }
  const prompt = normalizePromptField(entry.prompt)
  if (!prompt) {
    return null
  }
  const parsed = parsePaneKey(entry.paneKey)
  if (!parsed) {
    return null
  }
  const ptyId = terminalLayoutsByTabId[parsed.tabId]?.ptyIdsByLeafId?.[parsed.leafId]
  if (!ptyId) {
    return null
  }
  return {
    paneKey: entry.paneKey,
    ptyId,
    observedAt: entry.observation.observedAt,
    prompt
  }
}

/** Preserve prompt-submission receipts across batched status coalescing while a handoff is active. */
export function recordTerminalHandoffSubmission(receipt: TerminalHandoffSubmissionReceipt): void {
  if (!activeWatchCountByPaneKey.has(receipt.paneKey)) {
    return
  }
  receiptsByPaneKey.delete(receipt.paneKey)
  receiptsByPaneKey.set(receipt.paneKey, receipt)
  if (receiptsByPaneKey.size > MAX_SUBMISSION_RECEIPTS) {
    const oldestKey = receiptsByPaneKey.keys().next().value
    if (oldestKey !== undefined) {
      receiptsByPaneKey.delete(oldestKey)
    }
  }
  const listeners = listenersByPaneKey.get(receipt.paneKey)
  if (!listeners) {
    return
  }
  for (const listener of listeners) {
    listener()
  }
}

export function clearTerminalHandoffSubmissionsForPane(paneKey: string): void {
  receiptsByPaneKey.delete(paneKey)
}

export function clearTerminalHandoffSubmissionsByTabPrefix(tabIdPrefix: string): void {
  const prefix = `${tabIdPrefix}:`
  for (const key of receiptsByPaneKey.keys()) {
    if (key.startsWith(prefix)) {
      receiptsByPaneKey.delete(key)
    }
  }
}

export function getTerminalHandoffSubmissionReceipt(
  paneKey: string,
  ptyId: string
): TerminalHandoffSubmissionReceipt | undefined {
  const receipt = receiptsByPaneKey.get(paneKey)
  return receipt?.ptyId === ptyId ? receipt : undefined
}

export function subscribeTerminalHandoffSubmission(
  paneKey: string,
  listener: () => void
): () => void {
  let listeners = listenersByPaneKey.get(paneKey)
  if (!listeners) {
    listeners = new Set()
    listenersByPaneKey.set(paneKey, listeners)
  }
  listeners.add(listener)
  return () => {
    const current = listenersByPaneKey.get(paneKey)
    if (!current) {
      return
    }
    current.delete(listener)
    if (current.size === 0) {
      listenersByPaneKey.delete(paneKey)
    }
  }
}
