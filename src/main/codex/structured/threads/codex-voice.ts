import {
  isCodexAppServerRequestError,
  isCodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-request-error'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexSharedServerLease } from '../../app-server/shared-servers/codex-shared-server-lease'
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

// A shared lease can end while its physical provider still owns an unresolved voice call.
const voiceOwners = new WeakMap<CodexAppServerConnection, Map<string, symbol>>()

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
    session.voice.close(true)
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
      'Codex voice is unavailable for this chat. Retry after the previous call closes, or restart the Codex provider connection.'
    )
  }
  const physical =
    connection instanceof CodexSharedServerLease ? connection.host.connection : connection
  const owners = voiceOwners.get(physical) ?? new Map<string, symbol>()
  voiceOwners.set(physical, owners)
  if (owners.has(threadId)) {
    throw new Error(
      'Codex voice is unavailable for this chat. Restart the Codex provider connection when work is idle.'
    )
  }
  const owner = Symbol()
  owners.set(threadId, owner)
  const releaseOwner = (): void => {
    if (owners.get(threadId) === owner) {
      owners.delete(threadId)
    }
  }
  let stopped = false
  let answered = false
  let stopPending = false
  let stopInFlight = false
  let closedDuringStop = false
  let stopOutcomeUnknown = false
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
    close(confirmed = false) {
      if (confirmed) {
        closedDuringStop = true
        if (!stopInFlight && !stopOutcomeUnknown) {
          releaseOwner()
        }
      }
      if (session.voice === voice) {
        if (
          confirmed &&
          (stopInFlight || stopOutcomeUnknown) &&
          !connection.closed &&
          !session.ended
        ) {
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
    if (stopPending || stopOutcomeUnknown || session.voice !== voice) {
      return
    }
    stopPending = true
    const finish = (): void => {
      stopPending = false
      stopInFlight = false
    }
    // Retry only after a definite response; a timed-out thread-wide request may still run.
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
      .then(
        () => {
          finish()
          if (closedDuringStop) {
            voice.close(true)
          }
        },
        (error: unknown) => {
          if (
            stopInFlight &&
            !isCodexAppServerRequestError(error) &&
            !isCodexAppServerUnsupportedError(error)
          ) {
            stopOutcomeUnknown = true
          }
          finish()
          if (closedDuringStop && !stopOutcomeUnknown) {
            voice.close(true)
          }
        }
      )
  }
  const start = connection
    .request(
      'thread/realtime/start',
      { threadId, outputModality: 'audio', transport: { type: 'webrtc', sdp } },
      { timeoutMs: 15000 }
    )
    .catch((error: unknown) => {
      // Only a provider refusal proves the start never owned the call.
      if (isCodexAppServerRequestError(error) || isCodexAppServerUnsupportedError(error)) {
        voice.close(true)
      } else {
        voice.stop()
      }
    })
  session.voice = voice
  return voice.stop
}
