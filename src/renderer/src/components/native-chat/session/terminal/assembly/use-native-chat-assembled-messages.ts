import { useLayoutEffect, useMemo, useRef } from 'react'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import {
  isNativeChatOversizedPlaceholder,
  nativeChatRowMatchesOversizedPlaceholder
} from '../../../../../../../shared/native-chat/transcript/messages/native-chat-oversized-placeholder'
import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import {
  applyAppends,
  createIncrementalAssembler,
  type IncrementalChatAssembler,
  reset as resetAssembler
} from './native-chat-incremental-assembler'
import { prepareNativeChatLiveMessages } from './native-chat-live-message-preparation'

type AssemblyCache = {
  assembler: IncrementalChatAssembler
  baseSignature: string
  baseMessages: readonly NativeChatMessage[]
  transcript: readonly NativeChatMessage[]
  assembledMessages: NativeChatMessage[]
}

function cloneAssembler(assembler: IncrementalChatAssembler): IncrementalChatAssembler {
  return {
    byId: new Map(assembler.byId),
    byTurn: new Map(assembler.byTurn),
    messages: assembler.messages
  }
}

function sharesPrefix(
  whole: readonly NativeChatMessage[],
  prefix: readonly NativeChatMessage[],
  length: number
): boolean {
  for (let index = 0; index < length; index += 1) {
    if (whole[index] !== prefix[index]) {
      return false
    }
  }
  return true
}

function applyRowUpdates(
  held: readonly NativeChatMessage[],
  updates: ReadonlyMap<string, NativeChatMessage>
): NativeChatMessage[] {
  const transcript: NativeChatMessage[] = []
  for (const message of held) {
    if (isNativeChatOversizedPlaceholder(message)) {
      const collapsed: NativeChatMessage[] = []
      for (const rewrite of updates.values()) {
        if (nativeChatRowMatchesOversizedPlaceholder(message, rewrite)) {
          collapsed.push(rewrite)
        }
      }
      if (collapsed.length > 0) {
        transcript.push(...collapsed)
        continue
      }
    }
    const rewrite = updates.get(message.id)
    // Only a bounded placeholder may hand its id to a different role, once the row fits again.
    transcript.push(
      rewrite && (rewrite.role === message.role || isNativeChatOversizedPlaceholder(message))
        ? rewrite
        : message
    )
  }
  return transcript
}

/** Keeps transcript assembly off the status-only render axis. */
export function useNativeChatAssembledMessages(args: {
  agent: AgentType
  sessionId: string | null
  baseMessages: readonly NativeChatMessage[]
  appended: NativeChatMessage[]
  /** Newest in-place rewrite per id; replaces the copies already held, never adds a row. */
  updates?: ReadonlyMap<string, NativeChatMessage>
}): { assembledMessages: NativeChatMessage[]; normalizedMessages: NativeChatMessage[] } {
  const committedCacheRef = useRef<AssemblyCache | null>(null)
  const { agent, sessionId, baseMessages, appended, updates } = args

  const assembly = useMemo<AssemblyCache>(() => {
    const committed = committedCacheRef.current
    const held: readonly NativeChatMessage[] =
      appended.length > 0 ? [...baseMessages, ...appended] : baseMessages
    // The assembler keeps the first same-source copy of an id, so a rewrite must take its place first.
    // A collapsed placeholder stands for its whole provider row, so a rewrite may expand it back.
    const transcript = updates?.size ? applyRowUpdates(held, updates) : held
    const baseSignature = `${agent}\u0000${sessionId ?? ''}`
    const baseChanged =
      !committed ||
      baseSignature !== committed.baseSignature ||
      baseMessages !== committed.baseMessages
    const applied = committed?.transcript ?? []
    const isSuffixExtension =
      !baseChanged &&
      transcript.length >= applied.length &&
      sharesPrefix(transcript, applied, applied.length)
    // A discarded render must not mutate the last committed assembler; resets allocate fresh maps directly.
    const assembler = isSuffixExtension
      ? cloneAssembler(committed.assembler)
      : createIncrementalAssembler()

    const assembledMessages = isSuffixExtension
      ? transcript.length > applied.length
        ? applyAppends(assembler, transcript.slice(applied.length))
        : assembler.messages
      : resetAssembler(assembler, transcript)
    return { assembler, baseSignature, baseMessages, transcript, assembledMessages }
  }, [agent, appended, baseMessages, sessionId, updates])

  useLayoutEffect(() => {
    committedCacheRef.current = assembly
  }, [assembly])

  const normalizedMessages = useMemo(
    () => prepareNativeChatLiveMessages(assembly.assembledMessages, agent),
    [agent, assembly.assembledMessages]
  )
  return { assembledMessages: assembly.assembledMessages, normalizedMessages }
}
