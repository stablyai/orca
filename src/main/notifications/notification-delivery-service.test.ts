import { expect, it, vi } from 'vitest'
import { structuredAttentionOrigin } from '../../shared/agent-session/view/agent-session-attention'
import { chatPaneKey } from '../../shared/agent-session/view/chat-pane-address'
import type { JournalStatusState } from '../native-chat/agent-session-journal/journal-status-state'
import { StructuredAgentSessionTurnCompletionFeed } from '../native-chat/agent-session-wire/observations/structured-agent-session-turn-completion-feed'
import { getDefaultNotificationSettings } from '../../shared/notifications/notification-settings-defaults'
import type { NotificationDispatchRequest } from '../../shared/notifications/notification-settings-types'
import { createAnnouncedNotificationRegistry } from './announced-notification-registry'
import { createNotificationDeliveryService } from './notification-delivery-service'

const scope = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'ws',
  workspaceKind: 'folder'
} as const
const request: NotificationDispatchRequest = {
  source: 'agent-task-complete',
  agentState: 'blocked',
  notificationId: 'prompt:p1',
  paneKey: 'chat:s1',
  worktreeId: 'ws',
  isActiveWorktree: true,
  viewedPrompt: true,
  structuredOrigin: {
    scope,
    sessionId: 's1',
    cause: { kind: 'prompt', promptId: 'p1' },
    journalCursor: { epoch: 'e1', sequence: 5 }
  }
}
const view = {
  paneKey: 'chat:s1',
  sessionId: 's1',
  scope,
  observedCursor: { epoch: 'e1', sequence: 9 }
}

// #55144: the user's view read already covers the prompt raised in the active workspace.
function viewedPromptDelivery(suppressWhenFocused: boolean) {
  const announced = createAnnouncedNotificationRegistry()
  announced.take('chat:s1', view)
  const deliverNative = vi.fn(() => ({ delivered: true }) as const)
  const dispatchMobileNotification = vi.fn()
  const service = createNotificationDeliveryService({
    readNotificationSettings: () => ({ ...getDefaultNotificationSettings(), suppressWhenFocused }),
    findActiveWindow: () => null,
    isWindowVisible: () => true,
    setTrayAttention: () => {},
    isNotificationSupported: () => true,
    dispatchMobileNotification,
    readAuthorizationStatus: async () => 'authorized',
    recordDeliveryOutcome: () => {},
    deliverNative,
    platform: 'linux',
    now: () => 1,
    wasRead: announced.wasRead,
    promptWasSettled: announced.promptWasSettled,
    reserveNative: (dispatched) =>
      announced.reserveNative('chat:s1', 'prompt:p1', dispatched.structuredOrigin, dispatched),
    recordAnnounced: (dispatched) => {
      if (dispatched.viewedPrompt || !announced.wasRead(dispatched)) {
        announced.record('chat:s1', 'prompt:p1', dispatched.structuredOrigin, dispatched)
      }
    }
  })
  return { announced, service, deliverNative, dispatchMobileNotification }
}

it('alerts this desktop, not phones, on a viewed prompt when focus suppression is off', () => {
  const { announced, service, deliverNative, dispatchMobileNotification } =
    viewedPromptDelivery(false)
  expect(service.dispatch(request)).toEqual({ delivered: true })
  expect(deliverNative).toHaveBeenCalledOnce()
  expect(dispatchMobileNotification).not.toHaveBeenCalled()
  // The next view of the chat leaves the banner up.
  expect(announced.take('chat:s1', view)).toEqual([])
})

it('treats a viewed prompt as read when focus suppression is on', () => {
  const { service, deliverNative } = viewedPromptDelivery(true)
  expect(service.dispatch(request)).toEqual({ delivered: false, reason: 'already-read' })
  expect(deliverNative).not.toHaveBeenCalled()
})

it('keeps no banner for a prompt answered before its dispatch arrived', () => {
  const { announced, service, deliverNative } = viewedPromptDelivery(false)
  announced.takeSettledPrompts({
    scope,
    sessionId: 's1',
    pendingPromptIds: [],
    journalCursor: { epoch: 'e1', sequence: 7 }
  })
  expect(service.dispatch(request)).toEqual({ delivered: false, reason: 'already-read' })
  expect(deliverNative).not.toHaveBeenCalled()
  expect(announced.hasAnnouncement(request)).toBe(false)
})

it.each([
  { turn: 't1', expected: 'Should I publish it?' },
  { turn: 't2', expected: 'Codex finished.' }
])(
  'keeps the reply for $turn across identical observations while macOS checks permission',
  async ({ turn, expected }) => {
    vi.stubGlobal('process', { ...process, versions: { ...process.versions, electron: 'test' } })
    const cursor = { epoch: 'e', sequence: 3 }
    const feed = new StructuredAgentSessionTurnCompletionFeed({
      sessions: new Map([
        ['chat', { params: { location: scope }, journal: { cursor: () => cursor } }]
      ]),
      now: () => 1,
      readStatusState: async () => null,
      readChildWork: () => []
    })
    const delivered: string[] = []
    const service = createNotificationDeliveryService({
      readNotificationSettings: getDefaultNotificationSettings,
      findActiveWindow: () => null,
      isWindowVisible: () => true,
      setTrayAttention: () => {},
      isNotificationSupported: () => true,
      dispatchMobileNotification: null,
      readAuthorizationStatus: async () => 'authorized',
      recordDeliveryOutcome: () => {},
      platform: 'darwin',
      now: () => 1,
      deliverNative: (_, options) => {
        delivered.push(options.body)
        return { delivered: true }
      }
    })
    // A self-started turn without a reply shares the last turn's preview with the sidebar.
    const lastAssistantMessage =
      turn === 't1' ? 'The report is ready. '.repeat(9) : 'Should I publish it?'
    const state: JournalStatusState = {
      summary: { status: 'idle', latestPrompt: '', turnOutcome: 'success', lastAssistantMessage },
      latestRequest: {
        kind: 'turn',
        id: turn,
        turnState: 'completed',
        outcome: 'success',
        settledAt: 1
      },
      owesWork: false,
      pendingPromptIds: [],
      desktopQuestion: turn === 't1' ? 'Should I publish it?' : null
    }
    const dispatches: ReturnType<typeof service.dispatch>[] = []
    feed.subscribe({
      id: 'desktop',
      emit: (event) => {
        if (event.type === 'completion') {
          dispatches.push(
            service.dispatch({
              source: 'agent-task-complete',
              surface: 'agent-session',
              worktreeId: scope.workspaceId,
              paneKey: chatPaneKey('chat'),
              mobileDeliveredByHost: true,
              structuredOrigin: structuredAttentionOrigin(event),
              agentType: 'codex',
              agentState: 'done',
              agentTurnOutcome: event.completion.outcome,
              agentLastAssistantMessage: lastAssistantMessage
            })
          )
        }
      }
    })
    try {
      feed.observeProjection('chat', {
        ...cursor,
        sequence: 2,
        state: { ...state, latestRequest: null, desktopQuestion: undefined }
      })
      feed.observeProjection('chat', { ...cursor, state })
      // The permission callback runs after this metadata-only observation.
      feed.observeProjection('chat', { ...cursor, sequence: 4, state })
      await Promise.all(dispatches)
      expect(delivered).toEqual([expected])
    } finally {
      feed.clear()
      vi.unstubAllGlobals()
    }
  }
)
