import type { RpcContext } from '../../core'

let sequence = 0
/** Run a stream until its client leaves; `start` returns the stream's stop. */
export async function streamUntilClosed(
  kind: string,
  { runtime, signal, connectionId, requestId }: RpcContext,
  emitEnd: () => void,
  start: () => () => void
): Promise<void> {
  if (signal?.aborted) {
    return
  }
  // Register before awaits so an unsubscribe arriving during setup cancels before `start()` runs.
  const key = `${kind}:${connectionId ?? 'local'}:${++sequence}`
  let released = false
  let stop: (() => void) | null = null
  let finish: (() => void) | null = null
  let endOnRelease = true
  const release = () => runtime.parts.events.subscriptions.cleanup(key)
  runtime.parts.events.subscriptions.register(
    key,
    () => {
      if (released) {
        return
      }
      released = true
      stop?.()
      stop = null
      signal?.removeEventListener('abort', release)
      if (endOnRelease) {
        emitEnd()
      }
      finish?.()
    },
    connectionId,
    // Lets a client on a shared socket end this one stream by its request id.
    requestId
  )
  signal?.addEventListener('abort', release, { once: true })
  if (signal?.aborted) {
    release()
    return
  }
  try {
    await runtime.parts.host.openAgentSessionRecordStore()
  } catch (error) {
    if (released) {
      return
    }
    endOnRelease = false
    release()
    throw error
  }
  if (released || signal?.aborted) {
    release()
    return
  }
  await new Promise<void>((resolve) => {
    finish = resolve
    try {
      stop = start()
    } catch (error) {
      endOnRelease = false
      release()
      throw error
    }
    if (released || signal?.aborted) {
      release()
    }
  })
}
