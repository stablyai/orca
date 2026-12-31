import type { MobileNotificationDismissEvent } from '#shared/notifications/mobile-notification-events'
import { RuntimeMobileNotificationController } from './runtime-mobile-notification-controller'

export async function captureOriginalDeliveryRetirement(directory: string): Promise<{
  originalEpoch: string
  restartedEpoch: string
  event: MobileNotificationDismissEvent
}> {
  const scope = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'folder',
    workspaceKind: 'folder'
  } as const
  const original = new RuntimeMobileNotificationController()
  original.configureDismissalStore(directory)
  original.dispatch({
    type: 'notification',
    source: 'agent-task-complete',
    title: 'Allow?',
    body: '',
    notificationId: 'same',
    structuredOrigin: {
      scope,
      sessionId: 'session-a',
      journalCursor: { epoch: 'journal-a', sequence: 1 },
      cause: { kind: 'prompt', promptId: 'A' }
    }
  })
  await original.closeDismissals()
  const restarted = new RuntimeMobileNotificationController()
  restarted.configureDismissalStore(directory)
  let event: MobileNotificationDismissEvent | undefined
  restarted.onDispatched((value) => {
    if (value.type === 'dismiss') {
      event = value
    }
  })
  restarted.acknowledgeAttention({
    reads: [
      {
        scope,
        sessionId: 'session-a',
        observedCursor: { epoch: 'journal-a', sequence: 1 }
      }
    ]
  })
  // Why: the caller deletes the directory next; an unflushed write would recreate it.
  await restarted.closeDismissals()
  if (!event) {
    throw new Error('read did not withdraw the prompt')
  }
  return { originalEpoch: original.getEpoch(), restartedEpoch: restarted.getEpoch(), event }
}
