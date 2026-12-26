import { isDeepStrictEqual } from 'node:util'
import { AcpAgentError } from '../acp/transport/acp-errors'
import { AgentConversationCopyError } from '../native-chat/conversation-adoption/agent-conversation-copy-error'
import { vibeSessionHistory } from '../native-chat/transcript-history/mistral-vibe/vibe-history-pages'
import {
  createVibeForkMapping,
  vibeTurnKey,
  vibeUserBounds
} from '../native-chat/agent-session-journal/forks/vibe-fork-mapping'
import {
  vibeObject,
  vibeString,
  type VibeObject,
  type VibeRequest
} from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'

function forkEntryPayload(entry: VibeObject, imported: boolean) {
  const {
    id: _id,
    sessionId: _session,
    turnId: _turn,
    inputEntryId: _input,
    createdAt: _created,
    updatedAt: _updated,
    ...payload
  } = entry
  // Vibe reclassifies the source of each imported message as "harness".
  if (
    imported &&
    payload.type === 'message' &&
    (payload.source === 'turn_start' ||
      payload.source === 'turn_steer' ||
      payload.source === 'harness')
  ) {
    delete payload.source
  }
  return payload
}

function isHistoryOnlyRewind(entry: VibeObject): boolean {
  const prefix = 'checkpoint-rewind-'
  if (
    entry.type !== 'checkpoint' ||
    typeof entry.id !== 'string' ||
    !entry.id.startsWith(prefix) ||
    entry.id.length === prefix.length ||
    typeof entry.sessionId !== 'string' ||
    !Number.isSafeInteger(entry.createdAt) ||
    entry.updatedAt !== entry.createdAt ||
    entry.turnId !== null ||
    entry.inputEntryId !== null
  ) {
    return false
  }
  return isDeepStrictEqual(forkEntryPayload(entry, false), {
    type: 'checkpoint',
    kind: 'rewind',
    message: 'Conversation rewound',
    generationStatus: 'completed',
    relatedEntryId: null,
    details: { entryId: entry.id.slice(prefix.length), inplace: true, restoreFiles: false }
  })
}

function matchForkHistory(expected: VibeObject[], copy: VibeObject[], prefixOnly = false) {
  const matched: VibeObject[] = []
  let substantiveCount = 0
  for (const entry of expected) {
    const child = copy[matched.length]
    // Vibe's message import omits the native history-only rewind checkpoint.
    if (isHistoryOnlyRewind(entry)) {
      if (!child || !isHistoryOnlyRewind(child) || child.id !== entry.id) {
        continue
      }
    } else {
      substantiveCount++
    }
    if (!child) {
      return null
    }
    const imported =
      child.turnId == null &&
      child.source === 'harness' &&
      typeof child.id === 'string' &&
      /^imported-\d+$/.test(child.id)
    // Imported entry numbers index model messages. A gap hides a tool exchange or other context.
    if (imported && child.id !== `imported-${substantiveCount}`) {
      return null
    }
    if (!isDeepStrictEqual(forkEntryPayload(entry, imported), forkEntryPayload(child, imported))) {
      return null
    }
    matched.push(entry)
  }
  return prefixOnly || matched.length === copy.length ? matched : null
}

function missingEntry(error: unknown): boolean {
  return (
    error instanceof AcpAgentError &&
    !!error.data &&
    typeof error.data === 'object' &&
    'data' in error.data &&
    vibeObject(error.data.data ?? {}).harnessCode === 'fork_entry_not_found'
  )
}

function inexactFork(): AgentConversationCopyError {
  return new AgentConversationCopyError(
    'Vibe changed the conversation while copying it. Try a response before the affected tool call, subagent, or goal.'
  )
}

export function vibeForkTarget(reply: unknown, original: string, parent: string): string {
  const fork = vibeObject(reply)
  const target = vibeString(vibeObject(vibeObject(fork.state).session).id)
  if (!target || target === original || target === parent || fork.sourceSessionId !== parent) {
    throw new Error('Vibe returned an invalid fork identity')
  }
  return target
}

export async function forkVibeConversation(
  request: VibeRequest,
  sessionId: string,
  cwd: string,
  checkpoint?: string,
  signal?: AbortSignal
) {
  const source = await vibeSessionHistory(request, sessionId)
  const bounds = checkpoint ? vibeUserBounds(source, sessionId, checkpoint) : undefined
  const turnKey = checkpoint && vibeTurnKey(sessionId, checkpoint)
  const autonomous =
    !bounds && turnKey
      ? source.find((e) => e.turnId === turnKey && e.type === 'message' && e.role === 'assistant')
      : undefined
  if (checkpoint && !bounds && !autonomous) {
    throw new AgentConversationCopyError('The selected response has no saved Vibe fork checkpoint.')
  }
  const last = bounds?.last ?? autonomous
  const read = vibeObject(await request('session/read', { sessionId, history: null, turns: null }))
  const status = vibeObject(vibeObject(vibeObject(read.state).session).status)
  if (status.activeTurnId && (!last || status.activeTurnId === last.turnId)) {
    throw new AcpAgentError(-32602, 'Wait for the Vibe turn to finish before copying it')
  }
  const position = last ? source.indexOf(last) : -1
  const next = last
    ? source.findIndex(
        (e, i) =>
          i > position &&
          (isHistoryOnlyRewind(e) ||
            (e.type === 'message' && e.role === 'user') ||
            (typeof last.turnId === 'string' &&
              typeof e.turnId === 'string' &&
              e.turnId !== last.turnId))
      )
    : -1
  const expected = next < 0 ? source : source.slice(0, next)
  const makeFork = async (parent: string, anchor: { entryId?: string; afterTurnId?: string }) => {
    const fork = await request('session/fork', {
      sourceSessionId: parent,
      attach: false,
      agentConfig: { cwd },
      ...anchor
    })
    return vibeForkTarget(fork, sessionId, parent)
  }

  let target: string | undefined
  try {
    try {
      target = await makeFork(
        sessionId,
        bounds
          ? { entryId: vibeString(bounds.last.id) }
          : autonomous
            ? { afterTurnId: vibeString(autonomous.turnId) }
            : {}
      )
    } catch (error) {
      if (!bounds || !missingEntry(error)) {
        throw error
      }
      // A steer saved without a client ID can be addressed in an independent native copy.
      const temporary = await makeFork(sessionId, {})
      try {
        const copied = await vibeSessionHistory(request, temporary)
        const matched = matchForkHistory(expected, copied, true)
        const anchor = matched && copied[matched.indexOf(bounds.last)]
        if (!anchor) {
          throw inexactFork()
        }
        target = await makeFork(temporary, { entryId: vibeString(anchor.id) })
      } finally {
        await request('session/delete', { sessionId: temporary })
      }
    }
    let history = await vibeSessionHistory(request, target)
    let matched = matchForkHistory(expected, history)
    if (!matched) {
      if (typeof bounds?.last.turnId !== 'string') {
        throw inexactFork()
      }
      // A subagent notification can end an entry-based copy before the turn's last reply.
      await request('session/delete', { sessionId: target })
      target = undefined
      target = await makeFork(sessionId, { afterTurnId: bounds.last.turnId })
      history = await vibeSessionHistory(request, target)
      matched = matchForkHistory(expected, history)
      if (!matched) {
        throw inexactFork()
      }
    }
    const mapping = createVibeForkMapping(sessionId, target, matched, history)
    if (!mapping) {
      throw inexactFork()
    }
    signal?.throwIfAborted()
    return { sessionId: target, mapping }
  } catch (error) {
    if (target) {
      await request('session/delete', { sessionId: target })
    }
    throw error
  }
}
