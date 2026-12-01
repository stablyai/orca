import { WSL_CODEX_ACCOUNT_HISTORY_HELPER_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import {
  createNdjsonParser,
  encodeNdjson
} from '../../../../shared/json-stream/main-process-ndjson-framer'
import {
  openWslGuestNodeHelper,
  WslGuestProcessError
} from '../../../wsl/execution/wsl-guest-node-helper'
import {
  WSL_HISTORY_FRAME_BYTES,
  WSL_HISTORY_PASS_TIMEOUT_MS,
  type WslHistoryCommand,
  type WslHistoryRequest,
  type WslHistoryResponse,
  type WslHistoryResult
} from './wsl-codex-history-protocol'

export type WslHistoryGuestSession = {
  closed: Promise<void>
  retired: Promise<void>
  close(): void
  request(request: WslHistoryRequest, options: WslHistoryRequestOptions): WslHistoryRequestHandle
}

type WslHistoryRequestOptions = {
  signal: AbortSignal
  timeoutMs?: number
  onPreempt?: () => void
}

type WslHistoryRequestHandle = {
  id: number
  ready: Promise<boolean>
  result: Promise<WslHistoryResult>
}

const START_TIMEOUT_MS = 30_000
const CANCEL_GRACE_MS = 8_000
const COMMAND_NOT_FOUND = 127

/** The caller supplies an explicit-launch guard, including for runtime preparation and retry. */
export async function openWslHistorySession(
  distro: string,
  requireUserLaunch: () => Promise<void>,
  signal: AbortSignal
): Promise<WslHistoryGuestSession> {
  const open = (): Promise<WslHistoryGuestSession> =>
    startSession(distro, requireUserLaunch, signal)
  try {
    return await open()
  } catch (error) {
    if (!(error instanceof WslGuestProcessError) || error.code !== COMMAND_NOT_FOUND) {
      throw error
    }
    signal.throwIfAborted()
    return open()
  }
}

async function startSession(
  distro: string,
  requireUserLaunch: () => Promise<void>,
  signal: AbortSignal
): Promise<WslHistoryGuestSession> {
  const { channel, exited } = await openWslGuestNodeHelper({
    distro,
    helperFilename: WSL_CODEX_ACCOUNT_HISTORY_HELPER_FILENAME,
    helperLabel: 'Codex account history',
    helperArgs: [],
    requireRunning: requireUserLaunch,
    signal
  })
  const ready = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const requests = new Map<number, (response: WslHistoryResponse) => void>()
  let nextId = 1
  let ended = false

  const finish = (error: Error): void => {
    if (ended) {
      return
    }
    ended = true
    closed.resolve()
    ready.reject(error)
    for (const [id, receive] of requests) {
      receive({ id, error: error.message, code: null })
    }
    channel.close()
  }
  const onAbort = (): void => finish(new Error('WSL history session was stopped'))
  const parser = createNdjsonParser(
    (value) => {
      if (ended || !value || typeof value !== 'object' || !('id' in value)) {
        return
      }
      const response = value as WslHistoryResponse
      if (response.id === 0 && 'event' in response && response.event === 'ready') {
        ready.resolve()
      } else {
        requests.get(response.id)?.(response)
      }
    },
    finish,
    { maxLineBytes: WSL_HISTORY_FRAME_BYTES }
  )
  channel.setEncoding('utf8').on('data', (chunk: string) => parser.feed(chunk))
  void exited.then(
    () => finish(new Error('WSL history guest exited')),
    (error: Error) => finish(error)
  )
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) {
    onAbort()
  }
  void closed.promise.then(() => {
    signal.removeEventListener('abort', onAbort)
    parser.reset()
  })
  const startup = setTimeout(
    () => finish(new Error('WSL history guest did not start')),
    START_TIMEOUT_MS
  )
  startup.unref()
  try {
    await ready.promise
  } catch (error) {
    await exited.catch(() => {})
    throw error
  } finally {
    clearTimeout(startup)
  }

  const write = (command: WslHistoryCommand): void => {
    try {
      channel.write(encodeNdjson(command, WSL_HISTORY_FRAME_BYTES), (error) => {
        if (error) {
          finish(error)
        }
      })
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)))
    }
  }

  return {
    closed: closed.promise,
    retired: exited.catch(() => {}),
    close: () => finish(new Error('WSL history session was closed')),
    request(request, options) {
      const id = nextId++
      const started = Promise.withResolvers<boolean>()
      const result = Promise.withResolvers<WslHistoryResult>()
      void result.promise.catch(() => {})
      if (ended || options.signal.aborted) {
        started.resolve(false)
        result.reject(new Error('WSL history request stopped before admission'))
        return { id, ready: started.promise, result: result.promise }
      }
      let cancelTimer: NodeJS.Timeout | undefined
      let timeoutError: WslGuestProcessError | undefined
      const cancel = (): void => {
        cancelTimer = setTimeout(() => {
          finish(new Error('WSL history guest did not retire cancelled work'))
        }, CANCEL_GRACE_MS)
        cancelTimer.unref()
        write({ op: 'cancel', targetId: id })
      }
      const deadline = setTimeout(() => {
        timeoutError = new WslGuestProcessError('WSL history request timed out', null, true)
        finish(timeoutError)
      }, options.timeoutMs ?? WSL_HISTORY_PASS_TIMEOUT_MS)
      deadline.unref()
      requests.set(id, (response) => {
        if ('event' in response) {
          if (response.event === 'preempt') {
            options.onPreempt?.()
          } else {
            started.resolve(true)
          }
          return
        }
        clearTimeout(deadline)
        clearTimeout(cancelTimer)
        options.signal.removeEventListener('abort', cancel)
        requests.delete(id)
        started.resolve(false)
        if (timeoutError) {
          result.reject(timeoutError)
        } else if ('error' in response) {
          const error = new WslGuestProcessError(response.error, response.code)
          if (response.errorName) {
            error.name = response.errorName
          }
          result.reject(error)
        } else {
          result.resolve(response)
        }
      })
      options.signal.addEventListener('abort', cancel, { once: true })
      write({ ...request, id })
      return { id, ready: started.promise, result: result.promise }
    }
  }
}
