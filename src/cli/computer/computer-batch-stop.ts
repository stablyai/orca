import { RuntimeRpcFailureError } from '../runtime/connection/types'

const SIGNALS = ['SIGINT', 'SIGTERM'] as const
// Long enough for a local request, short enough that a signal still ends the process.
const STOP_WAIT_MS = 2_000

/**
 * False when the runtime itself answered with an error: it refused the batch or the batch is over.
 * Stopping then could only hit another batch that uses the same run id.
 */
export function batchMayStillRun(error: unknown): boolean {
  return !(error instanceof RuntimeRpcFailureError)
}

export type SignalSource = {
  pid: number
  once(signal: NodeJS.Signals, listener: () => void): unknown
  off(signal: NodeJS.Signals, listener: () => void): unknown
  kill(pid: number, signal: NodeJS.Signals): unknown
}

/**
 * Why: the runtime keeps a batch going when its caller's connection closes, so a process told to end
 * must stop its batches first. The signal is then raised again so the process ends the usual way.
 * Returns the function that removes the handlers.
 */
export function stopBatchesOnSignal(
  stopAll: () => Promise<unknown>,
  source: SignalSource = process
): () => void {
  const handlers = SIGNALS.map((signal) => {
    const handler = (): void => {
      release()
      const waited = new Promise((resolve) => setTimeout(resolve, STOP_WAIT_MS).unref())
      void Promise.race([stopAll().catch(() => {}), waited]).then(() =>
        source.kill(source.pid, signal)
      )
    }
    source.once(signal, handler)
    return { signal, handler }
  })
  const release = (): void => {
    for (const { signal, handler } of handlers) {
      source.off(signal, handler)
    }
  }
  return release
}
