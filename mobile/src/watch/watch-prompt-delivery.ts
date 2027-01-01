import { loadHostCatalog } from '../host-catalog/host-store'
import {
  readWatchPromptAction,
  watchPromptFingerprint,
  watchPromptNotificationCommand,
  type WatchPairedHost,
  type WatchPromptAction,
  type WatchPromptResponseInput
} from './watch-prompt-actions'

type PromptCommand = NonNullable<ReturnType<typeof watchPromptNotificationCommand>>

/** Queues a watch prompt action until its host can take it, and keeps a terminal reply until a snapshot read succeeds. */
export function createWatchPromptDelivery(options: {
  connectionOf: (hostId: string) => string | undefined
  worktreesReady: (hostId: string) => boolean
  deliver: (command: PromptCommand) => Promise<{ ok: boolean; reason?: string }>
}): {
  accept: (response: WatchPromptResponseInput) => void
  flush: () => void
} {
  const pending: WatchPromptResponseInput[] = []
  let pairedKeys: WatchPairedHost[] = []

  async function ensureCatalog(): Promise<boolean> {
    try {
      pairedKeys = (await loadHostCatalog()).map((host) => ({
        id: host.id,
        publicKeyB64: host.publicKeyB64
      }))
      return true
    } catch {
      return false
    }
  }

  function hostReady(action: WatchPromptAction): boolean {
    const state = options.connectionOf(action.hostId)
    if (state !== 'connected' && state !== 'offline') {
      return false
    }
    return (
      action.type === 'respond' ||
      !action.sessionKey.includes('|term|') ||
      options.worktreesReady(action.hostId)
    )
  }

  function remember(response: WatchPromptResponseInput): void {
    const identifier = response.notification.request.identifier
    const index = pending.findIndex((item) => item.notification.request.identifier === identifier)
    if (index !== -1) {
      pending[index] = response
    } else {
      pending.push(response)
    }
  }

  function keepWaiting(
    response: WatchPromptResponseInput,
    action: WatchPromptAction | null
  ): boolean {
    return action !== null || (watchPromptFingerprint(response) !== null && pairedKeys.length === 0)
  }

  async function deliverNotification(response: WatchPromptResponseInput): Promise<void> {
    const command = watchPromptNotificationCommand(response, pairedKeys)
    if (!command) {
      return
    }
    const reply = await options.deliver(command)
    if (!reply.ok) {
      // The notification is already consumed. A known-down host leaves the prompt open in the app.
      console.warn('[watch] prompt action was not delivered', reply.reason)
    }
  }

  async function flushPending(): Promise<void> {
    if (!(await ensureCatalog())) {
      return
    }
    const waiting: WatchPromptResponseInput[] = []
    for (const response of pending) {
      const action = readWatchPromptAction(response, pairedKeys)
      if (action && hostReady(action)) {
        void deliverNotification(response)
      } else if (keepWaiting(response, action)) {
        waiting.push(response)
      }
    }
    pending.length = 0
    pending.push(...waiting)
  }

  async function acceptResponse(response: WatchPromptResponseInput): Promise<void> {
    if (!(await ensureCatalog())) {
      remember(response)
      return
    }
    const action = readWatchPromptAction(response, pairedKeys)
    if (!action || !hostReady(action)) {
      if (keepWaiting(response, action)) {
        remember(response)
      }
      return
    }
    void deliverNotification(response)
  }

  return {
    accept(response) {
      void acceptResponse(response)
    },
    flush() {
      void flushPending()
    }
  }
}
