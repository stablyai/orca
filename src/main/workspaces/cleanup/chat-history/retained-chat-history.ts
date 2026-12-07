import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { parseOrcaSessionAddress } from '../../../../shared/agent-session/identity/orca-session-address'
import { botHomes } from '../../../../shared/bots/bot-home-of'
import { errorMessage } from '../../../../shared/errors/error-message'
import { WORKSPACE_CLEANUP_RULE_GRACE_MS } from '../../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type {
  RetainedChatHistoryPreview,
  WorkspaceCleanupRun
} from '../../../../shared/workspace-cleanup/workspace-cleanup-run'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordLastUsedAt } from '../../../runtime/agent-session/records/agent-session-record-forget'
import { clearSuccessor } from '../../../runtime/agent-session/records/agent-session-sender-identity-revision'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { forgetHostNativeChats, nativeChatWorkspaceFolder } from './deleted-workspace-native-chats'
import {
  canRetireWorkspaceHistory,
  historyWorktreeInventory,
  isIdleRetainedWorktree
} from './retained-history-custody'

// An hourly pass must be able to catch up when most eligible chats are small.
// The byte budget still stops the pass as soon as the selected history covers the excess.
const MAX_DELETIONS_PER_PASS = 128
const MEBIBYTE = 1024 * 1024
const MAX_RECLAIM_HEADROOM_BYTES = 64 * MEBIBYTE

type RetentionPass = {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  limitBytes: number
  signal?: AbortSignal
}

export function retainedHistoryLimitBytes(
  value = process.env.ORCA_RETAINED_CHAT_HISTORY_LIMIT_MIB
): number {
  const mib = Number(value)
  const bytes = mib * MEBIBYTE
  return Number.isSafeInteger(bytes) && Number.isInteger(mib) && bytes > 0 ? bytes : 0
}

function writableHost() {
  const host = getStructuredAgentSessionHost()
  return host && !host.deps.store.readOnly ? host : undefined
}

function clearLineageIds(records: readonly AgentSessionRecord[]): Set<string> {
  const lineage = new Set<string>()
  for (const record of records) {
    const successor = clearSuccessor(record)
    if (successor) {
      lineage.add(record.sessionId)
      lineage.add(successor)
    }
  }
  return lineage
}

function botHomeSessionIds(store: RuntimeStore): Set<string> {
  const bots = store.getBotsIncludingPending?.() ?? store.getBots?.() ?? []
  return new Set(
    bots.flatMap((bot) =>
      botHomes(bot).map(({ sessionId }) => parseOrcaSessionAddress(sessionId) ?? sessionId)
    )
  )
}

export async function previewRetainedChatHistory(
  pass: RetentionPass
): Promise<RetainedChatHistoryPreview | undefined> {
  const host = pass.limitBytes > 0 && !pass.signal?.aborted ? writableHost() : undefined
  if (!host) {
    return undefined
  }
  const records = () => host.deps.store.listRecords()
  const usage = await host.deps.store.retainedHistoryUsage(pass.limitBytes)
  const preview: RetainedChatHistoryPreview = {
    limitBytes: pass.limitBytes,
    allocatedBytes: usage.allocatedBytes,
    usedBytes: usage.usedBytes,
    state: usage.reclaimPending
      ? 'reclaim-pending'
      : usage.usedBytes <= pass.limitBytes
        ? 'under-limit'
        : 'held',
    chats: []
  }
  if (preview.state !== 'held' || usage.chats.length === 0 || pass.signal?.aborted) {
    return preview
  }
  const inventory = await historyWorktreeInventory(pass.runtime)
  if (inventory.truncated) {
    return preview
  }
  const idle = new Map(
    inventory.worktrees.filter(isIdleRetainedWorktree).map((row) => [row.worktreeId, row])
  )
  const allRecords = records()
  const byId = new Map(allRecords.map((record) => [record.sessionId, record]))
  const lineage = clearLineageIds(allRecords)
  const homeSessionIds = botHomeSessionIds(pass.store)
  const now = Date.now()
  const cutoff = now - WORKSPACE_CLEANUP_RULE_GRACE_MS
  const candidates = usage.chats.flatMap(({ sessionId, lastActivityAt }) => {
    const record = byId.get(sessionId)
    if (
      !record ||
      record.lastTurn?.state === 'open' ||
      lineage.has(sessionId) ||
      homeSessionIds.has(sessionId) ||
      host.hasSession(sessionId) ||
      host.isSessionTabVisible(sessionId) ||
      host.deps.store.isSessionInBackground(sessionId) ||
      host.deps.hasOpenDispatch?.(record)
    ) {
      return []
    }
    const path = nativeChatWorkspaceFolder(record, now)
    const worktree = idle.get(record.location.workspaceId)
    const lastUsedAt = Math.max(lastActivityAt, agentSessionRecordLastUsedAt(record))
    return worktree && worktree.path === path && lastUsedAt < cutoff
      ? [{ sessionId, worktree, lastActivityAt: lastUsedAt }]
      : []
  })
  candidates.sort(
    (left, right) =>
      left.lastActivityAt - right.lastActivityAt || left.sessionId.localeCompare(right.sessionId)
  )
  const workspaceCustody = new Map<string, boolean>()
  // Once over the cap, leave room for new writes until the next hourly pass.
  const headroom = Math.min(Math.floor(pass.limitBytes / 100), MAX_RECLAIM_HEADROOM_BYTES)
  let excess = usage.usedBytes - pass.limitBytes + headroom
  for (const { sessionId, lastActivityAt, worktree } of candidates) {
    if (pass.signal?.aborted || excess <= 0 || preview.chats.length >= MAX_DELETIONS_PER_PASS) {
      break
    }
    const allowed =
      workspaceCustody.get(worktree.worktreeId) ??
      (await canRetireWorkspaceHistory({ ...pass, records, worktree }))
    workspaceCustody.set(worktree.worktreeId, allowed)
    if (!allowed) {
      continue
    }
    const estimatedBytes = await host.deps.store.estimateRetainedHistoryBytes(sessionId, cutoff)
    if (estimatedBytes > 0) {
      preview.chats.push({ sessionId, path: worktree.path, lastActivityAt, estimatedBytes })
      excess -= estimatedBytes
    }
  }
  if (preview.chats.length > 0) {
    preview.state = 'over-limit'
  }
  return preview
}

export async function sweepRetainedChatHistory(
  pass: RetentionPass
): Promise<WorkspaceCleanupRun['retainedChatHistory']> {
  const preview = await previewRetainedChatHistory(pass)
  const host = writableHost()
  if (!preview || !host) {
    return undefined
  }
  let deleted = 0
  let failed = 0
  const records = () => host.deps.store.listRecords()
  for (const row of preview.chats) {
    const record = host.deps.store.getRecord(row.sessionId)
    if (!record || pass.signal?.aborted || writableHost() !== host) {
      break
    }
    const itemHost = pass.runtime.botItems
    const result = await forgetHostNativeChats(
      [record],
      async () => {
        const inventory = await historyWorktreeInventory(pass.runtime, record.location.workspaceId)
        const worktree = inventory.worktrees.find(
          (entry) =>
            entry.worktreeId === record.location.workspaceId &&
            entry.path === row.path &&
            isIdleRetainedWorktree(entry)
        )
        if (
          inventory.truncated ||
          !worktree ||
          writableHost() !== host ||
          pass.runtime.botItems !== itemHost ||
          pass.signal?.aborted ||
          clearLineageIds(records()).has(record.sessionId)
        ) {
          return false
        }
        return (
          (await canRetireWorkspaceHistory({ ...pass, records, worktree })) &&
          pass.runtime.botItems === itemHost &&
          !pass.signal?.aborted &&
          !botHomeSessionIds(pass.store).has(row.sessionId) &&
          !host.isSessionTabVisible(row.sessionId)
        )
      },
      {
        keepOpen: true,
        limitBytes: pass.limitBytes,
        guardCommit: async (commit) => {
          const release = pass.runtime.tryAcquireWorktreeTerminalFence(record.location.workspaceId)
          if (!release) {
            return false
          }
          try {
            return await (itemHost ? itemHost.itemWrites.withCleanupFence(commit) : commit())
          } finally {
            release()
          }
        }
      }
    )
    deleted += result.deleted
    failed += result.failed
    // A custody change invalidated the reviewed oldest-first prefix.
    if (result.deleted !== 1) {
      break
    }
  }
  const receipt = { ...preview, deleted, failed }
  try {
    const after = preview.chats.length
      ? await host.deps.store.retainedHistoryUsage(Number.MAX_SAFE_INTEGER)
      : preview
    return {
      ...receipt,
      usedBytesAfter: after.usedBytes,
      allocatedBytesAfter: after.allocatedBytes
    }
  } catch (cause) {
    return { ...receipt, usageError: errorMessage(cause) }
  }
}
