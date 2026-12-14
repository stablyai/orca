import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'

const FIRST_SWEEP_DELAY_MS = 2 * 60_000
const SWEEP_INTERVAL_MS = 6 * 60 * 60_000

export function scheduleChatFileCleanupSweep(
  sweep: (isStopped: () => boolean, signal: AbortSignal) => Promise<{ removed: number }>,
  logger: StructuredAgentSessionLogger,
  temporaryStorage: boolean
): () => void {
  let stopped = false
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = null
  const run = async (): Promise<void> => {
    let delay = temporaryStorage ? 30 * 60_000 : SWEEP_INTERVAL_MS
    try {
      const result = await sweep(() => stopped, controller.signal)
      if (temporaryStorage && result.removed > 0) {
        delay = 60_000
      }
    } catch (error) {
      logger.warn('chat file sweep failed', { scope: 'chatFiles.sweep', error })
    }
    arm(delay)
  }
  const arm = (delayMs: number): void => {
    if (!stopped) {
      timer = setTimeout(() => void run(), delayMs)
      timer.unref?.()
    }
  }
  arm(FIRST_SWEEP_DELAY_MS)
  return () => {
    stopped = true
    controller.abort(new Error('Chat storage cleanup stopped'))
    if (timer) {
      clearTimeout(timer)
    }
  }
}
