import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { runWithFinally } from '@/lib/run-with-finally'
import { structuredAgentSessionHostKey } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

const countdowns = new Map<string, Set<AbortController>>()

function countdownKey(target: RuntimeClientTarget, sessionId: string): string {
  return JSON.stringify([structuredAgentSessionHostKey(target), sessionId])
}

export function beginQueuedSendCountdown(target: RuntimeClientTarget, sessionId: string) {
  const key = countdownKey(target, sessionId)
  const controller = new AbortController()
  const active = countdowns.get(key) ?? new Set<AbortController>()
  active.add(controller)
  countdowns.set(key, active)
  return {
    signal: controller.signal,
    end: () => {
      if (active.delete(controller) && active.size === 0) {
        countdowns.delete(key)
      }
    }
  }
}

export function stopQueuedSendCountdowns<T>(
  target: RuntimeClientTarget,
  sessionId: string,
  stop: () => Promise<T>
): Promise<T> {
  const active = countdowns.get(countdownKey(target, sessionId))
  if (!active?.size) {
    return stop()
  }
  const stopped = Promise.withResolvers<void>()
  // The Stop must reach the host before releasing the hold that protects against automatic delivery.
  for (const controller of active) {
    controller.abort(stopped.promise)
  }
  return runWithFinally(stop, stopped.resolve)
}

export async function waitForQueuedSendCountdown(
  signal: AbortSignal
): Promise<'send' | 'undo' | 'stop'> {
  if (!signal.aborted) {
    const result = await new Promise<'send' | 'undo' | 'stop'>((resolve) => {
      const finish = (result: 'send' | 'undo' | 'stop') => {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        toast.dismiss(notice)
        resolve(result)
      }
      const stop = () => finish('stop')
      const notice = toast.message(
        translate(
          'components.native-chat.queuedMessages.sendingSoon',
          'Sending queued message in 5 seconds.'
        ),
        {
          duration: Infinity,
          action: {
            label: translate('components.native-chat.queuedMessages.undo', 'Undo'),
            onClick: (event) => {
              event.preventDefault()
              finish('undo')
            }
          }
        }
      )
      const timer = setTimeout(() => finish('send'), 5_000)
      signal.addEventListener('abort', stop, { once: true })
    })
    if (!signal.aborted) {
      return result
    }
  }
  await signal.reason
  return 'stop'
}
