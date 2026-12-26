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
    session.fence !== fence ||
    session.readOnly ||
    session.ended ||
    session.orcaClose ||
    connection.closed ||
    isCodexSessionAuthRetired(session)
  ) {
    throw new Error('Codex voice is unavailable for this chat.')
  }
  if (session.voice) {
    session.voice.retryStop()
    throw new Error(
      'Codex voice is unavailable for this chat. The previous call may need to close first.'
    )
  }
  let stopped = false
  let answered = false
  let stopPending = false
  let stopInFlight = false
  let closedDuringStop = false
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
        if (stopInFlight && !connection.closed && !session.ended) {
          closedDuringStop = true
          return
        }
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
      requestStop()
      emit(null)
    },
    retryStop() {
      if (stopped) {
        requestStop()
      }
    }
  }
  function requestStop(): void {
    if (stopPending || session.voice !== voice) {
      return
    }
    stopPending = true
    const finish = (): void => {
      stopPending = false
      stopInFlight = false
    }
    // One bounded stop per explicit attempt; do not overlap a previous stop or release on refusal.
    void start
      .then(async () => {
        if (session.voice !== voice || connection.closed) {
          return
        }
        if (
          session.fence !== fence ||
          session.connection !== connection ||
          session.threadId !== threadId
        ) {
          throw new Error('Codex voice ownership changed.')
        }
        stopInFlight = true
        await connection.request('thread/realtime/stop', { threadId }, { timeoutMs: 5000 })
      })
      .then(() => {
        finish()
        if (closedDuringStop) {
          voice.close()
        }
      }, finish)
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
