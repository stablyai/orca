import { isDeepStrictEqual } from 'node:util'
import { AcpAgentError } from '../acp/transport/acp-errors'
import { vibeSessionHistory } from './vibe-history-pages'
import { vibeUserBounds, type VibeForkMapping } from './vibe-fork-mapping'
import { vibeObject, vibeString, type VibeObject, type VibeRequest } from './vibe-wire-values'

export async function forkVibeConversation(
  request: VibeRequest,
  sessionId: string,
  cwd: string,
  checkpoint?: string,
  signal?: AbortSignal
) {
  const source = await vibeSessionHistory(request, sessionId)
  const bounds = checkpoint ? vibeUserBounds(source, sessionId, checkpoint) : undefined
  if (checkpoint && !bounds) {
    throw new AcpAgentError(-32602, 'The Vibe fork checkpoint is unavailable')
  }
  const read = vibeObject(await request('session/read', { sessionId, history: null, turns: null }))
  const status = vibeObject(vibeObject(vibeObject(read.state).session).status)
  if (status.activeTurnId && (!bounds || status.activeTurnId === bounds.last.turnId)) {
    throw new AcpAgentError(-32602, 'Wait for the Vibe turn to finish before copying it')
  }
  const last = bounds ? source.indexOf(bounds.last) : -1
  const next = bounds
    ? source.findIndex(
        (e, i) =>
          i > last &&
          ((e.type === 'message' && e.role === 'user') ||
            (typeof bounds.last.turnId === 'string' &&
              typeof e.turnId === 'string' &&
              e.turnId !== bounds.last.turnId))
      )
    : -1
  const expected = (next < 0 ? source : source.slice(0, next)).filter(
    (e) => e.type === 'message' && (e.role === 'user' || e.role === 'assistant')
  )
  const makeFork = async (parent: string, entryId?: unknown) => {
    const fork = vibeObject(
      await request('session/fork', {
        sourceSessionId: parent,
        attach: false,
        agentConfig: { cwd },
        ...(entryId ? { entryId } : {})
      })
    )
    const target = vibeString(vibeObject(vibeObject(fork.state).session).id)
    if (!target || target === sessionId || target === parent || fork.sourceSessionId !== parent) {
      throw new Error('Vibe returned an invalid fork identity')
    }
    return target
  }
  const messages = (entries: VibeObject[]) =>
    entries.filter((e) => e.type === 'message' && (e.role === 'user' || e.role === 'assistant'))
  let target: string
  try {
    target = await makeFork(sessionId, bounds?.last.id)
  } catch (error) {
    // Older steers lack the client entry ID the native fork operation requires.
    if (
      !bounds ||
      !(error instanceof AcpAgentError) ||
      !error.data ||
      typeof error.data !== 'object' ||
      !('data' in error.data) ||
      vibeObject(error.data.data ?? {}).harnessCode !== 'fork_entry_not_found'
    ) {
      throw error
    }
    const temporary = await makeFork(sessionId)
    try {
      const copied = messages(await vibeSessionHistory(request, temporary))
      const position = expected.indexOf(bounds.last)
      if (
        !copied[position] ||
        !sameMessages(expected.slice(0, position + 1), copied.slice(0, position + 1))
      ) {
        throw new Error('Could not locate the fork checkpoint in copied history')
      }
      target = await makeFork(temporary, copied[position]!.id)
    } finally {
      await request('session/delete', { sessionId: temporary })
    }
  }
  let history: VibeObject[]
  try {
    history = messages(await vibeSessionHistory(request, target))
    signal?.throwIfAborted()
    if (!sameMessages(expected, history)) {
      throw new Error('Vibe did not preserve the requested fork transcript')
    }
  } catch (error) {
    await request('session/delete', { sessionId: target })
    throw error
  }
  const groups = new Map<string, [string, string]>()
  const entries = new Map<string, string>()
  const aliases = new Map<string, string>()
  for (const [i, e] of expected.entries()) {
    if (e.role !== 'user') {
      continue
    }
    const id = vibeString(e.id),
      childId = vibeString(history[i]!.id)
    const turn = typeof e.turnId === 'string' ? e.turnId : id
    entries.set(id, childId)
    aliases.set(id, turn)
    groups.set(turn, [groups.get(turn)?.[0] ?? childId, childId])
  }
  for (const [id, turn] of aliases) {
    groups.set(id, groups.get(turn)!)
  }
  const mapping: VibeForkMapping = {
    source: sessionId,
    target,
    entries: Object.fromEntries(entries),
    turns: Object.fromEntries(groups)
  }
  return { sessionId: target, mapping }
}

function sameMessages(expected: VibeObject[], actual: VibeObject[]) {
  return (
    expected.length === actual.length &&
    expected.every(
      (e, i) => e.role === actual[i]!.role && isDeepStrictEqual(e.content, actual[i]!.content)
    )
  )
}
