import { dirname, join } from 'node:path'
import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import type { FileWithMtime } from '../../session-scanner-types'
import type { TranscriptMessageSink } from '../../transcripts/session-transcript-consumers'
import {
  createAccumulator,
  finalizeSession,
  updateTimeline
} from '../../parsing/session-scanner-accumulator'
import { addSessionText } from '../../parsing/session-scanner-messages'
import { readVibeProjection } from '../../../native-chat/transcript-history/mistral-vibe/vibe-stored-projection'
import { readVibeTranscript } from '../../../native-chat/transcript-history/mistral-vibe/vibe-transcript-reader'
import { vibeHistoryMessages } from '../../../native-chat/transcript-history/mistral-vibe/vibe-history-messages'
import {
  vibeObject,
  vibeNumber
} from '../../../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { scanVibeLegacyHistory } from '../../../native-chat/transcript-history/mistral-vibe/vibe-legacy-history'
import { isVibeLegacyMetaPath } from '../../../native-chat/transcript-history/mistral-vibe/vibe-legacy-session'

export async function scanVibeHistory(
  file: FileWithMtime,
  platform: NodeJS.Platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  signal?.throwIfAborted()
  if (isVibeLegacyMetaPath(file.path)) {
    return scanVibeLegacyHistory(file, platform, messages, signal)
  }
  const { projection, sessionId, entries } = await readVibeProjection(
    dirname(file.path),
    signal,
    messages?.active ? 'projection-with-entries' : 'projection'
  )
  const value = vibeObject(projection)
  const session = vibeObject(vibeObject(value.snapshot).session)
  if (
    session.id !== sessionId ||
    session.parentSessionId ||
    (session.rootSessionId && session.rootSessionId !== sessionId) ||
    session.startedBySessionId ||
    session.spawnedBySessionId
  ) {
    return null
  }
  const api = vibeObject(value.session_api)
  const config = vibeObject(api.agent_config)
  const accumulator = createAccumulator({ agent: 'mistral-vibe', file, sessionId, messages })
  accumulator.cwd = typeof config.workdir === 'string' ? config.workdir : null
  accumulator.model =
    typeof vibeObject(config.completion ?? {}).model === 'string'
      ? String(vibeObject(config.completion).model)
      : null
  accumulator.title = typeof session.title === 'string' ? session.title : null
  accumulator.totalTokens =
    vibeNumber(vibeObject(session.tokenUsage ?? {}).inputTokens) +
    vibeNumber(vibeObject(session.tokenUsage ?? {}).outputTokens)
  updateTimeline(accumulator, new Date(vibeNumber(session.createdAt)).toISOString())
  updateTimeline(accumulator, new Date(vibeNumber(session.updatedAt)).toISOString())
  const counted = messages?.active === true
  if (counted) {
    const history = entries
      ? vibeHistoryMessages(entries)
      : await readVibeTranscript(join(dirname(file.path), 'CURRENT'), sessionId, signal)
    for (const message of history) {
      signal?.throwIfAborted()
      const text = message.blocks
        .flatMap((block) =>
          block.type === 'text' ? [block.text] : block.type === 'tool-result' ? [block.output] : []
        )
        .join('\n\n')
      if (message.role === 'user' || message.role === 'assistant' || message.role === 'tool') {
        addSessionText(accumulator, { role: message.role, text, timestamp: message.timestamp })
        accumulator.messageCount++
      }
      await messages.drain?.()
    }
  } else {
    accumulator.messageCount = Object.keys(vibeObject(api.turn_outcomes ?? {})).length * 2
    if (typeof session.preview === 'string') {
      addSessionText(accumulator, {
        role: 'user',
        text: session.preview,
        timestamp: session.createdAt
      })
    }
  }
  const found = finalizeSession(accumulator, platform)
  // Only the provider reader can count messages; the listing has turn ids alone.
  return found && !counted ? { ...found, messageCountEstimated: true } : found
}
