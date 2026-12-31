// Rule 6 of teammate-rules.ts: a teammate's read never writes the owner's notification attention.
import { expect, it } from 'vitest'
import {
  getRuntimeDesktopSurface,
  setRuntimeDesktopSurface
} from '../construction/runtime-desktop-surface'
import { RuntimeMobileNotificationController } from '../push/notifications/runtime-mobile-notification-controller'
import type { MobileNotificationEvent } from '#shared/notifications/mobile-notification-events'
import { OrcaRuntimeService } from '../orca-runtime'
import type { RpcCallerScope } from '../rpc/callers/rpc-caller-scope'

const SCOPE = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'folder',
  workspaceKind: 'folder'
} as const
const CURSOR = { epoch: 'journal', sequence: 1 }

/** What reaches clients and phones after `reader` read the chat that a phone alert is about. */
function afterReadBy(reader: RpcCallerScope | undefined) {
  const { events } = new OrcaRuntimeService().parts
  const heard: string[] = []
  events.clientEvents.on((event) => heard.push(event.type))
  events.mobileNotifications.onDispatched((event) => heard.push(event.type))
  events.acknowledgeOwnerAttention(
    { reads: [{ scope: SCOPE, sessionId: 'chat', observedCursor: CURSOR }] },
    reader
  )
  events.mobileNotifications.dispatch({
    type: 'notification',
    source: 'agent-task-complete',
    title: 'Done',
    body: '',
    structuredOrigin: {
      scope: SCOPE,
      sessionId: 'chat',
      journalCursor: CURSOR,
      cause: { kind: 'prompt', promptId: 'prompt' }
    }
  })
  return heard
}

it("counts the owner's read and ignores a teammate's", () => {
  expect(afterReadBy(undefined)).toEqual(['notificationAttentionAcknowledged'])
  expect(afterReadBy({ kind: 'bot-share', botId: 'bot-1', accountId: 'carol' })).toEqual([
    'notification'
  ])
})

it('dismisses a delivered alert without advancing past a held burst or losing its first alert', async () => {
  const phone = new RuntimeMobileNotificationController()
  const events: MobileNotificationEvent[] = []
  phone.onDispatched((event) => events.push(event))
  const alert = { type: 'notification', source: 'test', title: 'Done', body: '' } as const
  phone.dispatch({ ...alert, notificationId: 'old' })
  const surface = getRuntimeDesktopSurface()
  const away = Promise.withResolvers<boolean>()
  setRuntimeDesktopSurface({ ...surface, requestDesktopAway: () => away.promise })
  try {
    for (let i = 0; i < 257; i++) {
      phone.dispatch({ ...alert, notificationId: String(i) })
    }
    phone.dismiss('old')
    expect.soft(events[1]).toEqual({
      type: 'dismiss',
      notificationId: 'old',
      dismissedDelivery: {
        notificationId: 'old',
        notificationEpoch: phone.getEpoch(),
        notificationSeq: 259
      }
    })
    expect(phone.getMissedSince(1)).toEqual([])
    away.resolve(true)
    await away.promise
    expect(events.filter((event) => event.type === 'notification')).toHaveLength(258)
    expect(events.filter((event) => event.type === 'dismiss')).toHaveLength(1)
    expect(phone.getMissedSince(1)).toHaveLength(256)
  } finally {
    setRuntimeDesktopSurface(surface)
    await phone.closeDismissals()
  }
})
