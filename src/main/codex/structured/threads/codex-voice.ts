import { CodexAppServerTimeoutError } from '../../app-server/codex-app-server-request-error'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { isCodexHistoricalReplay, isCodexSessionAuthRetired } from '../launch/codex-auth-retirement'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'

type VoiceSession = Pick<
  CodexSession,
  | 'threadId'
  | 'voice'
  | 'connection'
  | 'fence'
  | 'ended'
  | 'readOnly'
  | 'orcaClose'
  | 'auth'
  | 'codexHome'
>

export function routeCodexVoice(session: VoiceSession, method: string, params: unknown): void {
  const frame = readRecord(params)
  if (!session.voice || frame.threadId !== session.threadId || isCodexHistoricalReplay(session)) {
    return
  }
  if (method === 'thread/realtime/sdp' && typeof frame.sdp === 'string') {
    session.voice.answer(frame.sdp)
  } else if (method === 'thread/realtime/error') {
    session.voice.stop()
  } else if (method === 'thread/realtime/closed') {
    session.voice.close()
  }
}

export function openCodexVoice(
  session: VoiceSession,
  fence: number,
  sdp: string,
  emit: (answer: string | null) => void
): () => void {
  const { connection, threadId } = session
  if (
    session.voice ||
    session.fence !== fence ||
    session.readOnly ||
    session.ended ||
    session.orcaClose ||
    connection.closed ||
    isCodexSessionAuthRetired(session)
  ) {
    throw new Error('Codex voice is unavailable for this chat.')
  }
  let stopped = false
  let answered = false
  const voice = {
    get active() {
      return !stopped
    },
    answer(answer: string) {
      if (!stopped && !answered) {
        answered = true
        emit(answer)
      }
    },
    close() {
      if (session.voice === voice) {
        delete session.voice
        if (!stopped) {
          emit(null)
        }
      }
    },
    // Stop addresses the whole thread. An old subscription must never stop its successor.
    stop() {
      if (session.voice !== voice || stopped) {
        return
      }
      stopped = true
      // Stop can acknowledge before the final thread-only closed notification arrives.
      void start.then(stopThread).catch(voice.close)
      emit(null)
    }
  }
  async function stopThread(): Promise<void> {
    if (session.voice === voice && !connection.closed) {
      await connection.request('thread/realtime/stop', { threadId }, { timeoutMs: 5000 })
    }
  }
  const start = connection
    .request(
      'thread/realtime/start',
      { threadId, outputModality: 'audio', transport: { type: 'webrtc', sdp } },
      { timeoutMs: 15000 }
    )
    .catch((error: unknown) => {
      // A timeout can leave the call running. A confirmed refusal never owned the thread.
      if (error instanceof CodexAppServerTimeoutError) {
        voice.stop()
      } else {
        voice.close()
      }
    })
  session.voice = voice
  return voice.stop
}
