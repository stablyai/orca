import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { toolExecutionMetadata } from '#shared/native-chat/tools/native-chat-tool-identity'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type {
  CodexItemStreamState,
  CodexPendingItemPatch
} from './codex-structured-item-stream-contracts'
import type { CodexThreadItem } from './codex-thread-item-identity'

export const MAX_CODEX_ITEM_STREAM_STATES = 256
export const MAX_CODEX_ITEM_STREAM_PENDING_PATCHES = 128
export const MAX_CODEX_ITEM_STREAM_RETAINED_BYTES = 32 * 1024 * 1024
export const MAX_CODEX_ITEM_STREAM_PENDING_PATCH_BYTES = 8 * 1024 * 1024
export const MAX_CODEX_ITEM_STREAM_ITEM_BYTES = 64 * 1024

export function codexStructuredItemKey(threadId: string, itemId: string): string {
  const key = `${encodeURIComponent(threadId)}:${encodeURIComponent(itemId)}`
  if (Buffer.byteLength(key, 'utf8') <= 1024) {
    return key
  }
  let hash = 2166136261
  for (const byte of Buffer.from(key, 'utf8')) {
    hash ^= byte
    hash = Math.imul(hash, 16777619)
  }
  return `${key.slice(0, 960)}:${(hash >>> 0).toString(16)}`
}

export function pendingPatchBytes(pending: { body: unknown }): number {
  return Buffer.byteLength(JSON.stringify(pending.body), 'utf8')
}

/** Drops the oldest pending patches past the cap; returns the bytes they held. */
export function trimCodexPendingPatches(pending: Map<string, { body: unknown }>): number {
  let freed = 0
  while (pending.size > MAX_CODEX_ITEM_STREAM_PENDING_PATCHES) {
    const oldest = pending.keys().next().value
    if (typeof oldest !== 'string') {
      break
    }
    const patch = pending.get(oldest)
    freed += patch ? pendingPatchBytes(patch) : 0
    pending.delete(oldest)
  }
  return freed
}

export function boundStreamItem(item: Record<string, unknown>): Record<string, unknown> {
  if (Buffer.byteLength(JSON.stringify(item), 'utf8') <= MAX_CODEX_ITEM_STREAM_ITEM_BYTES) {
    return item
  }
  return {
    type: item.type,
    id: item.id,
    ...(typeof item.source === 'string' ? { source: item.source } : {}),
    ...(typeof item.command === 'string'
      ? { command: sliceAtCodeUnitLimit(item.command, 4096) }
      : {}),
    ...(typeof item.cwd === 'string' ? { cwd: sliceAtCodeUnitLimit(item.cwd, 4096) } : {}),
    ...(typeof item.status === 'string' ? { status: item.status } : {}),
    ...toolExecutionMetadata(item)
  }
}

/** A thought's row takes the time its first words are saved, when it can first be shown. */
export function codexRowStart(
  { type }: Pick<CodexThreadItem, 'type'>,
  startedAt: number | undefined
): { observedAt?: number } {
  return startedAt === undefined || type === 'reasoning' ? {} : { observedAt: startedAt }
}

export function codexItemStreamState(
  item: CodexThreadItem,
  identity: AgentJournalItemIdentity,
  startedAt?: number
): CodexItemStreamState {
  return {
    item: { ...boundStreamItem(item), type: item.type, id: item.id },
    identity,
    ...(startedAt === undefined ? {} : { startedAt })
  }
}

/** Bounded retention for rejected fileChange patch snapshots awaiting retry. */
export class CodexPendingPatchStore {
  private readonly patches = new Map<string, CodexPendingItemPatch>()
  private retainedBytes = 0

  get(key: string): CodexPendingItemPatch | undefined {
    return this.patches.get(key)
  }

  keys(): IterableIterator<string> {
    return this.patches.keys()
  }

  put(key: string, next: CodexPendingItemPatch): boolean {
    const previous = this.patches.get(key)
    const previousBytes = previous ? pendingPatchBytes(previous) : 0
    const nextBytes = pendingPatchBytes(next)
    if (
      nextBytes > MAX_CODEX_ITEM_STREAM_PENDING_PATCH_BYTES ||
      this.retainedBytes - previousBytes + nextBytes > MAX_CODEX_ITEM_STREAM_RETAINED_BYTES
    ) {
      return false
    }
    this.retainedBytes = Math.max(0, this.retainedBytes - previousBytes) + nextBytes
    this.patches.set(key, next)
    this.retainedBytes = Math.max(0, this.retainedBytes - trimCodexPendingPatches(this.patches))
    return true
  }

  delete(key: string): void {
    const pending = this.patches.get(key)
    if (pending) {
      this.retainedBytes = Math.max(0, this.retainedBytes - pendingPatchBytes(pending))
      this.patches.delete(key)
    }
  }

  clear(): void {
    this.patches.clear()
    this.retainedBytes = 0
  }
}
