import {
  BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD
} from '#shared/backend/backend-control-lane'
import {
  NOTIFICATION_FACTS,
  NOTIFICATION_PHONE,
  NotificationFactsSchema
} from '#shared/backend/backend-notifications'
import type { NotificationPhoneMessage } from '../../backend/backend-notifications'
import type { BackendRuntimeControlClient } from '../runtime-client/backend-runtime-forwarding'
import { resolvedNotificationWorkspace } from '../../notifications/notification-workspace'
import type { NotificationDeliveryService } from '../../notifications/notification-delivery-service'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult
} from '#shared/notifications/notification-settings-types'

const MAX_AGE_MS = 5 * 60_000

type Pending = {
  request: NotificationDispatchRequest | 'startup' | 'retirement'
  expires: number
  attempts: number
  controller?: AbortController
  run(signal: AbortSignal): Promise<() => void>
  drop?(read: boolean): void
}

/** One deadline timer for all unanswered notices and phone retirements, in arrival order. */
export function createNotificationRequests(backend: BackendRuntimeControlClient) {
  const pending = new Set<Pending>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let connected = false
  let disposed = false

  function remove(item: Pending): void {
    pending.delete(item)
    if (!pending.size && timer) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  function drop(item: Pending, read = false): void {
    remove(item)
    item.controller?.abort()
    item.drop?.(read)
  }

  function schedule(expires: number): void {
    if (timer || !Number.isFinite(expires)) {
      return
    }
    timer = setTimeout(
      () => {
        timer = undefined
        for (const item of pending) {
          if (item.request === 'startup') {
            continue
          }
          if (item.expires > Date.now()) {
            schedule(item.expires)
            break
          }
          drop(item)
        }
      },
      Math.max(0, expires - Date.now())
    )
    timer.unref?.()
  }

  async function start(item: Pending): Promise<void> {
    if (Date.now() >= item.expires || (typeof item.request === 'object' && item.attempts === 2)) {
      drop(item)
      return
    }
    const controller = new AbortController()
    item.controller = controller
    item.attempts++
    let complete: () => void
    try {
      complete = await item.run(controller.signal)
    } catch {
      // Only a new connection can retry. The old attempt may unwind after its replacement.
      if (!controller.signal.aborted && typeof item.request === 'object' && item.attempts === 2) {
        drop(item)
      }
      return
    }
    if (controller.signal.aborted) {
      return
    }
    if (Date.now() >= item.expires) {
      drop(item)
      return
    }
    remove(item)
    complete()
  }

  function submit(input: Pick<Pending, 'request' | 'run' | 'drop'>) {
    if (disposed) {
      input.drop?.(false)
      return
    }
    const expires = input.request === 'startup' ? Infinity : Date.now() + MAX_AGE_MS
    const item = { ...input, expires, attempts: 0 }
    pending.add(item)
    schedule(expires)
    if (connected) {
      void start(item)
    }
  }

  function ask(request: NotificationDispatchRequest | 'startup', signal: AbortSignal) {
    return backend.callRuntimeControl(
      BACKEND_RUNTIME_CONTROL_INVOKE_METHOD,
      {
        channel: NOTIFICATION_FACTS,
        senderId: 0,
        args: [request]
      },
      signal
    )
  }

  return {
    startup(prompt: () => void) {
      submit({
        request: 'startup',
        async run(signal) {
          const eligible = await ask('startup', signal)
          return () => {
            if (eligible === true) {
              prompt()
            }
          }
        }
      })
    },
    send(message: NotificationPhoneMessage) {
      const notify = (signal?: AbortSignal) =>
        backend.callRuntimeControl(
          BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
          {
            channel: NOTIFICATION_PHONE,
            senderId: 0,
            args: [message]
          },
          signal
        )
      if (message.method === 'dispatchMobileNotification') {
        void notify().catch(() => {})
      } else {
        submit({
          request: 'retirement',
          async run(signal) {
            await notify(signal)
            return () => {}
          }
        })
      }
    },
    dispatch(
      request: NotificationDispatchRequest,
      delivery: Promise<NotificationDeliveryService>,
      scope: (request: NotificationDispatchRequest) => NotificationDispatchRequest
    ): Promise<NotificationDispatchResult> {
      const result = Promise.withResolvers<NotificationDispatchResult>()
      const service = delivery.catch(() => null)
      submit({
        request,
        drop: (read) =>
          result.resolve({ delivered: false, reason: read ? 'already-read' : 'not-displayed' }),
        async run(signal) {
          const [reply, target] = await Promise.all([ask(request, signal), service])
          const facts = NotificationFactsSchema.safeParse(reply).data
          return () => {
            if (!facts?.owner || !target) {
              result.resolve({
                delivered: false,
                reason: facts?.owner ? 'not-displayed' : 'host-muted'
              })
              return
            }
            try {
              result.resolve(
                target.dispatch(
                  scope({
                    ...request,
                    ...(facts.workspace && { [resolvedNotificationWorkspace]: facts.workspace }),
                    ...(facts.bot && { agentBotSession: true as const }),
                    ...(facts.slack && { agentRepliesInSlack: true as const })
                  }),
                  facts.phoneSnoozed
                )
              )
            } catch (error) {
              result.reject(error)
            }
          }
        }
      })
      return result.promise
    },
    cancel(matches: (request: NotificationDispatchRequest) => boolean) {
      for (const item of pending) {
        if (typeof item.request === 'object' && matches(item.request)) {
          drop(item, true)
        }
      }
    },
    connectionChanged(ready: boolean) {
      if (disposed || connected === ready) {
        return
      }
      connected = ready
      for (const item of pending) {
        if (connected) {
          void start(item)
        } else {
          item.controller?.abort()
        }
      }
    },
    dispose() {
      disposed = true
      for (const item of pending) {
        drop(item)
      }
    }
  }
}
