import type { NativeChatMerger } from '../../../../../../src/shared/native-chat/transcript/streaming/native-chat-merge'
import type { NativeChatTranscriptPage } from '../../../../../../src/shared/native-chat/transcript/streaming/native-chat-transcript-frames'
import { isRecord } from '../../../../../../src/shared/validation/record'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { RPC_REQUEST_MIN_ACK_MS } from '../../../../transport/rpc/rpc-request-budget'
import { nativeChatSessionPageRead } from '../../agent-session/mobile-native-chat-page-read-operations'
import { OLDER_PAGE_BUDGET_MS } from './use-mobile-older-page-loader'
import type {
  AppliedMobileNativeChatFrame,
  MobileNativeChatStreamFrame
} from './mobile-native-chat-stream-frame'

// OpenCode polls once a second. Check once after a burst, and periodically through a long turn.
const QUIET_MS = 1_500
const MAX_WAIT_MS = 5_000

function isOlderPage(
  value: unknown,
  before: number,
  merger: NativeChatMerger,
  count: number,
  seen: Set<string>
): value is NativeChatTranscriptPage {
  if (
    !isRecord(value) ||
    typeof value.hasMore !== 'boolean' ||
    typeof value.beforeOffset !== 'number' ||
    !Number.isSafeInteger(value.beforeOffset) ||
    value.beforeOffset < 0 ||
    // SQLite returns the requested cursor when the older range is empty.
    value.beforeOffset > before ||
    !Array.isArray(value.messages) ||
    (value.hasMore && !value.messages.length)
  ) {
    return false
  }
  let previous = value.beforeOffset
  for (const row of value.messages) {
    if (
      !isRecord(row) ||
      typeof row.id !== 'string' ||
      seen.has(row.id) ||
      (merger.indexById.get(row.id) ?? -1) >= count ||
      !Array.isArray(row.blocks) ||
      typeof row.transcriptOffset !== 'number' ||
      !Number.isSafeInteger(row.transcriptOffset) ||
      row.transcriptOffset < previous ||
      row.transcriptOffset >= before
    ) {
      return false
    }
    seen.add(row.id)
    previous = row.transcriptOffset
  }
  return true
}

// Matching the tail keeps a reader in place, but can't rule out edits or deletions on earlier pages.
export function createOpenCodeHistoryRefresh(args: {
  client: RpcClient
  agent: string
  sessionId: string
  transcriptPath: string | null
  merger: NativeChatMerger
  retryPageSize: number
  publish: (page: NativeChatTranscriptPage) => void
}) {
  const { client, agent, sessionId, transcriptPath, merger } = args
  if (agent !== 'opencode' && agent !== 'opencode2') {
    return null
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  let active: { id: string; controller: AbortController } | undefined
  let boundary: { id: string; beforeOffset: number } | undefined
  let repeat = false
  let retryAvailable = true
  let deadline = 0
  const cancel = () => {
    clearTimeout(timer)
    active?.controller.abort()
    active = undefined
    boundary = undefined
    repeat = false
    retryAvailable = true
    deadline = 0
  }

  // The host may cut even a single requested window into several byte-limited pages.
  const readPrefix = async (limit: number, beforeOffset: number, signal: AbortSignal) => {
    const expires = Date.now() + OLDER_PAGE_BUDGET_MS
    const pages: NativeChatTranscriptPage['messages'][] = []
    const seen = new Set<string>()
    // A range loaded in small pages can exceed SQLite's byte limit in a single read.
    const pageSize = retryAvailable ? limit : args.retryPageSize
    let hasMore = true
    while (hasMore && seen.size < limit && !signal.aborted) {
      const timeoutMs = expires - Date.now()
      if (timeoutMs < RPC_REQUEST_MIN_ACK_MS) {
        return null
      }
      const response = await nativeChatSessionPageRead
        .request(
          client,
          {
            agent,
            sessionId,
            limit: Math.min(pageSize, limit - seen.size),
            beforeOffset,
            capabilities: { transcriptSourceOrder: 1 },
            ...(transcriptPath ? { transcriptPath } : {})
          },
          { signal, failWhenDisconnected: true, timeoutMs }
        )
        .catch(() => null)
      const reply = response && nativeChatSessionPageRead.interpret(response)
      if (!reply?.accepted || !isOlderPage(reply.value, beforeOffset, merger, limit, seen)) {
        return null
      }
      pages.push(reply.value.messages)
      hasMore = reply.value.hasMore
      beforeOffset = reply.value.beforeOffset
    }
    return { messages: pages.toReversed().flat(), hasMore, beforeOffset }
  }

  const read = async () => {
    clearTimeout(timer)
    deadline = 0
    if (!boundary) {
      return
    }
    if (active) {
      repeat = true
      return
    }
    repeat = false
    const { id, beforeOffset } = boundary
    const limit = merger.indexById.get(id)
    if (!limit || merger.list[limit].transcriptOffset !== beforeOffset) {
      return
    }
    const controller = new AbortController()
    active = { id, controller }
    const page = await readPrefix(limit, beforeOffset, controller.signal)
    if (controller.signal.aborted) {
      return
    }
    active = undefined
    // A concurrent prepend changed the requested range. Never drop the page the reader just fetched.
    if (merger.indexById.get(id) !== limit) {
      void read()
      return
    }
    // Only a complete read can prove that older rows disappeared.
    if (page) {
      args.publish({ ...page, messages: [...page.messages, ...merger.list.slice(limit)] })
    }
    const retry = !page && retryAvailable
    retryAvailable = !!page
    if (repeat) {
      void read()
    } else if (retry && !deadline) {
      timer = setTimeout(() => void read(), MAX_WAIT_MS)
    }
  }

  function observe(frame: MobileNativeChatStreamFrame, applied: AppliedMobileNativeChatFrame) {
    if (applied.kind === 'ignored') {
      return
    }
    if (applied.kind === 'error' || applied.windowReplaced || applied.cursorInvalidated) {
      cancel()
      return
    }
    if (frame.type === 'appended') {
      return
    }
    const first = frame.messages?.[0]?.id
    const firstIndex = first && merger.indexById.get(first)
    const beforeOffset = frame.beforeOffset
    if (!first || beforeOffset === undefined || !firstIndex) {
      cancel()
      return
    }
    if (frame.type === 'snapshot') {
      cancel()
    } else if (active && (merger.indexById.get(active.id) ?? Infinity) > firstIndex) {
      // A wider replacement supersedes part of the read. Keep the original burst deadline.
      active.controller.abort()
      active = undefined
    }
    boundary = { id: first, beforeOffset }
    clearTimeout(timer)
    if (frame.type === 'snapshot' || repeat) {
      void read()
      return
    }
    const now = Date.now()
    deadline ||= now + MAX_WAIT_MS
    timer = setTimeout(() => void read(), Math.min(QUIET_MS, deadline - now))
  }

  return { observe, cancel }
}
