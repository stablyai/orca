// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { notificationDeliveryId } from '../../../../../shared/notifications/notification-delivery-id'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type {
  NotificationDispatchRequest,
  NotificationSettings
} from '../../../../../shared/notifications/notification-settings-types'
import { getStoredSettings, writeStoredSettings } from '../preferences/web-preferences-store'
import { createWebUiApi } from '../preferences/web-ui-api'
import { createNotificationsApi } from './web-notifications-api'

class StubNotification {
  static permission: NotificationPermission = 'granted'
  static constructorError: Error | null = null
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => {
    return StubNotification.permission
  })
  static instances: StubNotification[] = []

  readonly title: string
  readonly options: NotificationOptions
  close = vi.fn(() => {
    this.onclose?.()
  })
  onclick: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onshow: (() => void) | null = null

  constructor(title: string, options: NotificationOptions = {}) {
    if (StubNotification.constructorError) {
      throw StubNotification.constructorError
    }
    this.title = title
    this.options = options
    StubNotification.instances.push(this)
  }
}

const PANE_1 = 'tab-1:11111111-1111-4111-8111-111111111111'
const PANE_2 = 'tab-2:22222222-2222-4222-8222-222222222222'

let focusSpy: ReturnType<typeof vi.fn>
let originalSecureContext: PropertyDescriptor | undefined
let originalVisibility: PropertyDescriptor | undefined
let originalHasFocus: PropertyDescriptor | undefined

function setSecureContext(value: boolean): void {
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value })
}

function setDocumentFocus(visible: boolean, focused: boolean): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (visible ? 'visible' : 'hidden')
  })
  Object.defineProperty(document, 'hasFocus', {
    configurable: true,
    value: () => focused
  })
}

function setNotificationPreferences(overrides: Partial<NotificationSettings>): void {
  const current = getStoredSettings()
  writeStoredSettings({
    ...current,
    notifications: { ...current.notifications, ...overrides }
  })
}

beforeEach(() => {
  window.localStorage.clear()
  StubNotification.permission = 'granted'
  StubNotification.constructorError = null
  StubNotification.requestPermission.mockClear()
  StubNotification.instances = []
  vi.stubGlobal('Notification', StubNotification)
  originalSecureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext')
  originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
  originalHasFocus = Object.getOwnPropertyDescriptor(document, 'hasFocus')
  setSecureContext(true)
  setDocumentFocus(true, false)
  focusSpy = vi.fn()
  Object.defineProperty(window, 'focus', { configurable: true, value: focusSpy })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  if (originalSecureContext) {
    Object.defineProperty(window, 'isSecureContext', originalSecureContext)
  } else {
    Reflect.deleteProperty(window, 'isSecureContext')
  }
  if (originalVisibility) {
    Object.defineProperty(document, 'visibilityState', originalVisibility)
  }
  if (originalHasFocus) {
    Object.defineProperty(document, 'hasFocus', originalHasFocus)
  }
})

describe('web notifications capability', () => {
  it('requires Notification and a secure context, and maps permission states', async () => {
    setSecureContext(false)
    const insecure = createNotificationsApi()
    await expect(insecure.getPermissionStatus()).resolves.toMatchObject({ supported: false })
    await expect(insecure.probeDelivery()).resolves.toEqual({
      state: 'unsupported',
      authoritative: true
    })
    await expect(
      insecure.dispatch({ source: 'agent-task-complete', agentState: 'done' })
    ).resolves.toEqual({ delivered: false, reason: 'not-supported' })

    setSecureContext(true)
    StubNotification.permission = 'default'
    const defaultApi = createNotificationsApi()
    await expect(defaultApi.getPermissionStatus()).resolves.toMatchObject({
      supported: true,
      requested: false
    })
    await expect(defaultApi.probeDelivery()).resolves.toEqual({
      state: 'awaiting-decision',
      authoritative: true
    })
    await expect(
      defaultApi.dispatch({ source: 'agent-task-complete', agentState: 'done' })
    ).resolves.toEqual({ delivered: false, reason: 'not-displayed' })
    expect(StubNotification.requestPermission).not.toHaveBeenCalled()

    StubNotification.permission = 'denied'
    const deniedApi = createNotificationsApi()
    await expect(deniedApi.getPermissionStatus()).resolves.toMatchObject({ requested: true })
    await expect(deniedApi.probeDelivery()).resolves.toEqual({
      state: 'blocked',
      authoritative: true
    })
    await expect(
      deniedApi.dispatch({ source: 'agent-task-complete', agentState: 'done' })
    ).resolves.toEqual({ delivered: false, reason: 'blocked-by-system' })

    StubNotification.permission = 'granted'
    const grantedApi = createNotificationsApi()
    await expect(grantedApi.probeDelivery()).resolves.toEqual({
      state: 'delivered',
      authoritative: true
    })
  })

  it('waits for browser display confirmation on test notifications', async () => {
    vi.useFakeTimers()
    const api = createNotificationsApi()
    const timedOut = api.dispatch({ source: 'test', requireDisplayConfirmation: true })
    await vi.advanceTimersByTimeAsync(2500)
    await expect(timedOut).resolves.toEqual({ delivered: false, reason: 'not-displayed' })

    const shown = api.dispatch({ source: 'test', requireDisplayConfirmation: true })
    StubNotification.instances[1]!.onshow?.()
    await expect(shown).resolves.toEqual({ delivered: true })
  })

  it('rejects malformed requests and shows granted notifications with shared copy', async () => {
    const api = createNotificationsApi()
    await expect(Reflect.apply(api.dispatch, api, [null])).resolves.toEqual({
      delivered: false,
      reason: 'invalid-request'
    })
    await expect(Reflect.apply(api.dispatch, api, [{ source: 'unknown' }])).resolves.toEqual({
      delivered: false,
      reason: 'invalid-request'
    })
    await expect(
      Reflect.apply(api.dispatch, api, [{ source: 'test', structuredOrigin: {} }])
    ).resolves.toEqual({ delivered: false, reason: 'invalid-request' })

    await expect(
      api.dispatch({
        source: 'agent-task-complete',
        agentType: 'claude',
        agentState: 'done',
        worktreeLabel: 'Acme',
        notificationId: 'task-1',
        worktreeId: 'repo-1::/ws'
      })
    ).resolves.toEqual({ delivered: true })
    expect(StubNotification.instances).toHaveLength(1)
    const shown = StubNotification.instances[0]!
    expect(shown.title).toBe('Acme - Claude finished')
    expect(shown.options).toMatchObject({ body: 'Claude finished.', tag: 'task-1' })
  })
})

describe('web notification settings and suppression', () => {
  it('filters by notification source settings and always allows test when enabled', async () => {
    setNotificationPreferences({
      enabled: true,
      agentTaskComplete: false,
      agentNeedsInput: true,
      terminalBell: false,
      suppressWhenFocused: false
    })
    const api = createNotificationsApi()
    await expect(
      api.dispatch({ source: 'agent-task-complete', agentState: 'done', worktreeId: 'ws' })
    ).resolves.toEqual({ delivered: false, reason: 'source-disabled' })
    await expect(api.dispatch({ source: 'terminal-bell', worktreeId: 'ws' })).resolves.toEqual({
      delivered: false,
      reason: 'source-disabled'
    })
    await expect(
      api.dispatch({ source: 'agent-task-complete', agentState: 'blocked', worktreeId: 'ws' })
    ).resolves.toEqual({ delivered: true })
    await expect(api.dispatch({ source: 'test' })).resolves.toEqual({ delivered: true })

    setNotificationPreferences({ enabled: false })
    await expect(api.dispatch({ source: 'test' })).resolves.toEqual({
      delivered: false,
      reason: 'disabled'
    })
  })

  it('suppresses quiet bot replies', async () => {
    const api = createNotificationsApi()
    await expect(
      api.dispatch({
        source: 'agent-task-complete',
        agentState: 'done',
        agentBotSession: true,
        agentLastAssistantMessage: 'NO_REPLY',
        worktreeId: 'ws'
      })
    ).resolves.toEqual({ delivered: false, reason: 'quiet-bot-reply' })
  })

  it('suppresses focused active-worktree events unless the source is a test', async () => {
    setNotificationPreferences({ suppressWhenFocused: true })
    setDocumentFocus(true, true)
    const api = createNotificationsApi()
    await expect(
      api.dispatch({
        source: 'agent-task-complete',
        agentState: 'done',
        worktreeId: 'repo-1::/ws',
        isActiveWorktree: true
      })
    ).resolves.toEqual({ delivered: false, reason: 'suppressed-focus' })
    await expect(
      api.dispatch({
        source: 'agent-task-complete',
        agentState: 'done',
        worktreeId: 'repo-1::/ws-2',
        isActiveWorktree: false
      })
    ).resolves.toEqual({ delivered: true })
    await expect(
      api.dispatch({
        source: 'test',
        worktreeId: 'repo-1::/ws',
        isActiveWorktree: true
      })
    ).resolves.toEqual({ delivered: true })

    setNotificationPreferences({ suppressWhenFocused: false })
    await expect(
      api.dispatch({
        source: 'agent-task-complete',
        agentState: 'done',
        worktreeId: 'repo-1::/ws-3',
        isActiveWorktree: true
      })
    ).resolves.toEqual({ delivered: true })
  })

  it('collapses burst duplicates but lets test notifications bypass cooldown', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    setNotificationPreferences({ terminalBell: true, suppressWhenFocused: false })
    const api = createNotificationsApi()
    await expect(
      api.dispatch({ source: 'terminal-bell', worktreeId: 'ws', terminalTitle: 'shell' })
    ).resolves.toEqual({ delivered: true })
    await expect(
      api.dispatch({ source: 'terminal-bell', worktreeId: 'ws', terminalTitle: 'shell' })
    ).resolves.toEqual({ delivered: false, reason: 'cooldown' })
    await expect(api.dispatch({ source: 'test' })).resolves.toEqual({ delivered: true })
    await expect(api.dispatch({ source: 'test' })).resolves.toEqual({ delivered: true })
  })

  it('does not consume cooldown when notification construction fails or display errors', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    setNotificationPreferences({ terminalBell: true, suppressWhenFocused: false })
    const api = createNotificationsApi()
    const dispatchBell = () =>
      api.dispatch({ source: 'terminal-bell', worktreeId: 'ws-fail', terminalTitle: 'shell' })
    StubNotification.constructorError = new Error('blocked')
    await expect(dispatchBell()).resolves.toEqual({ delivered: false, reason: 'not-displayed' })
    StubNotification.constructorError = null
    await expect(dispatchBell()).resolves.toEqual({ delivered: true })
    StubNotification.instances[0]!.onerror?.()
    await expect(dispatchBell()).resolves.toEqual({ delivered: true })
    vi.setSystemTime(new Date('2026-01-01T00:00:05Z'))
    await expect(dispatchBell()).resolves.toEqual({ delivered: true })
    StubNotification.instances[1]!.onerror?.()
    await expect(dispatchBell()).resolves.toEqual({ delivered: false, reason: 'cooldown' })
  })

  it('scopes browser notification tags by execution host', async () => {
    const api = createNotificationsApi()
    const dispatch = (executionHost: NotificationDispatchRequest['executionHost']) =>
      api.dispatch({ source: 'test', notificationId: 'shared', executionHost })
    await expect(dispatch('runtime:env-1')).resolves.toEqual({ delivered: true })
    await expect(dispatch('runtime:env-2')).resolves.toEqual({ delivered: true })
    expect(StubNotification.instances[0]!.close).not.toHaveBeenCalled()
    const env1 = notificationDeliveryId('shared', 'runtime:env-1')
    await expect(api.dismiss([env1])).resolves.toEqual({ dismissed: 1 })
    expect(StubNotification.instances[0]!.close).toHaveBeenCalledOnce()
    expect(StubNotification.instances[1]!.close).not.toHaveBeenCalled()
  })

  it('does not consume cooldown for rejected permission or insecure contexts', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    setNotificationPreferences({ terminalBell: true, suppressWhenFocused: false })
    const api = createNotificationsApi()

    setSecureContext(false)
    await expect(
      api.dispatch({ source: 'terminal-bell', worktreeId: 'ws-insecure', terminalTitle: 'shell' })
    ).resolves.toEqual({ delivered: false, reason: 'not-supported' })
    setSecureContext(true)
    await expect(
      api.dispatch({ source: 'terminal-bell', worktreeId: 'ws-insecure', terminalTitle: 'shell' })
    ).resolves.toEqual({ delivered: true })

    StubNotification.permission = 'default'
    await expect(
      api.dispatch({ source: 'terminal-bell', worktreeId: 'ws-default', terminalTitle: 'shell' })
    ).resolves.toEqual({ delivered: false, reason: 'not-displayed' })
    StubNotification.permission = 'denied'
    await expect(
      api.dispatch({ source: 'terminal-bell', worktreeId: 'ws-denied', terminalTitle: 'shell' })
    ).resolves.toEqual({ delivered: false, reason: 'blocked-by-system' })
    StubNotification.permission = 'granted'
    await expect(
      api.dispatch({ source: 'terminal-bell', worktreeId: 'ws-default', terminalTitle: 'shell' })
    ).resolves.toEqual({ delivered: true })
    await expect(
      api.dispatch({ source: 'terminal-bell', worktreeId: 'ws-denied', terminalTitle: 'shell' })
    ).resolves.toEqual({ delivered: true })
  })
})

describe('web notification clicks and lifecycle', () => {
  it('routes terminal clicks to focusTerminal after focusing and closing', async () => {
    setNotificationPreferences({ terminalBell: true, suppressWhenFocused: false })
    const ui = createWebUiApi()
    const focusTerminal = vi.fn()
    const unsubscribe = ui.onFocusTerminal(focusTerminal)
    try {
      const api = createNotificationsApi()
      await expect(
        api.dispatch({
          source: 'terminal-bell',
          worktreeId: 'repo-1::/ws',
          paneKey: PANE_1,
          terminalTitle: 'shell'
        })
      ).resolves.toEqual({ delivered: true })
      const shown = StubNotification.instances[0]!
      shown.onclick?.()
      expect(focusSpy).toHaveBeenCalledOnce()
      expect(shown.close).toHaveBeenCalledOnce()
      expect(focusTerminal).toHaveBeenCalledWith({
        tabId: 'tab-1',
        worktreeId: 'repo-1::/ws',
        leafId: '11111111-1111-4111-8111-111111111111',
        ackPaneKeyOnSuccess: PANE_1,
        flashFocusedPane: true,
        scrollToBottomIfOutputSinceLastView: true
      })
    } finally {
      unsubscribe()
    }
  })

  it('routes structured chat clicks to focusEditorTab and worktree-only routes to activation', async () => {
    setNotificationPreferences({ suppressWhenFocused: false })
    const ui = createWebUiApi()
    const focusEditorTab = vi.fn()
    const activateWorktree = vi.fn()
    const unsubscribeEditor = ui.onFocusEditorTab(focusEditorTab)
    const unsubscribeWorktree = ui.onActivateWorktree(activateWorktree)
    try {
      const api = createNotificationsApi()
      const paneKey = chatPaneKey('session-1')
      await expect(
        api.dispatch({
          source: 'agent-task-complete',
          surface: 'agent-session',
          worktreeId: 'folder:bot-home',
          paneKey,
          agentState: 'done'
        })
      ).resolves.toEqual({ delivered: true })
      StubNotification.instances[0]!.onclick?.()
      expect(focusEditorTab).toHaveBeenCalledWith({
        tabId: parsePaneKey(paneKey)?.tabId,
        worktreeId: 'folder:bot-home',
        paneKey,
        userInitiated: true
      })

      await expect(
        api.dispatch({
          source: 'agent-task-complete',
          worktreeId: 'repo-2::/other',
          agentState: 'done'
        })
      ).resolves.toEqual({ delivered: true })
      StubNotification.instances[1]!.onclick?.()
      expect(activateWorktree).toHaveBeenCalledWith({
        worktreeId: 'repo-2::/other',
        repoId: 'repo-2'
      })
    } finally {
      unsubscribeEditor()
      unsubscribeWorktree()
    }
  })

  it('activates folder workspaces for worktree-only clicks without a pane key', async () => {
    setNotificationPreferences({ suppressWhenFocused: false })
    const ui = createWebUiApi()
    const activateWorktree = vi.fn()
    const unsubscribe = ui.onActivateWorktree(activateWorktree)
    try {
      const api = createNotificationsApi()
      await expect(
        api.dispatch({
          source: 'agent-task-complete',
          worktreeId: 'folder:offline',
          agentState: 'done'
        })
      ).resolves.toEqual({ delivered: true })
      StubNotification.instances[0]!.onclick?.()
      expect(activateWorktree).toHaveBeenCalledWith({ worktreeId: 'folder:offline' })
    } finally {
      unsubscribe()
    }
  })

  it('keeps viewed prompt banners until explicit acknowledgement or chat close', async () => {
    setNotificationPreferences({ suppressWhenFocused: false })
    const api = createNotificationsApi()
    const scope = {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: 'ws-viewed',
      workspaceKind: 'folder' as const
    }
    const sessionId = 'session-viewed'
    const paneKey = chatPaneKey(sessionId)
    const dispatchViewedPrompt = (notificationId: string, promptId: string) =>
      api.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        notificationId,
        attentionKey: notificationId,
        worktreeId: 'ws-viewed',
        paneKey,
        agentState: 'blocked',
        viewedPrompt: true,
        structuredOrigin: {
          scope,
          sessionId,
          cause: { kind: 'prompt', promptId },
          journalCursor: { epoch: 'e1', sequence: 5 }
        }
      })
    const read = {
      paneKey,
      sessionId,
      scope,
      observedCursor: { epoch: 'e1', sequence: 6 }
    }

    await expect(dispatchViewedPrompt('viewed-1', 'p1')).resolves.toEqual({ delivered: true })
    await expect(api.dismiss([], [paneKey], [read])).resolves.toEqual({ dismissed: 0 })
    await expect(api.acknowledgeAttention({ reads: [read] })).resolves.toEqual({ dismissed: 0 })
    expect(StubNotification.instances[0]!.close).not.toHaveBeenCalled()
    await expect(api.dismiss([], [paneKey], [{ ...read, intent: 'explicit' }])).resolves.toEqual({
      dismissed: 1
    })

    await expect(dispatchViewedPrompt('viewed-2', 'p2')).resolves.toEqual({ delivered: true })
    await expect(api.structuredChatClosed(paneKey)).resolves.toBeUndefined()
    expect(StubNotification.instances[1]!.close).toHaveBeenCalledOnce()
  })

  it('settles matching prompt banners, suppresses late prompts, and keeps newer or unrelated ones', async () => {
    setNotificationPreferences({ suppressWhenFocused: false })
    const api = createNotificationsApi()
    const scope = {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: 'ws-settle',
      workspaceKind: 'folder' as const
    }
    const otherScope = { ...scope, workspaceId: 'ws-other' }
    const dispatchPrompt = (
      sessionId: string,
      promptId: string,
      journalCursor: { epoch: string; sequence: number },
      options: {
        scope?: typeof scope
        executionHost?: NotificationDispatchRequest['executionHost']
      } = {}
    ) =>
      api.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        notificationId: `${sessionId}:${promptId}`,
        attentionKey: `${sessionId}:${promptId}`,
        worktreeId: 'ws-settle',
        paneKey: chatPaneKey(sessionId),
        agentState: 'blocked',
        viewedPrompt: true,
        ...(options.executionHost ? { executionHost: options.executionHost } : {}),
        structuredOrigin: {
          scope: options.scope ?? scope,
          sessionId,
          cause: { kind: 'prompt', promptId },
          journalCursor
        }
      })

    await expect(dispatchPrompt('s1', 'p1', { epoch: 'e1', sequence: 5 })).resolves.toEqual({
      delivered: true
    })
    await expect(dispatchPrompt('s1', 'p2', { epoch: 'e1', sequence: 6 })).resolves.toEqual({
      delivered: true
    })
    await expect(dispatchPrompt('s2', 'p3', { epoch: 'e1', sequence: 5 })).resolves.toEqual({
      delivered: true
    })
    await expect(
      dispatchPrompt('s1', 'p4', { epoch: 'e1', sequence: 5 }, { scope: otherScope })
    ).resolves.toEqual({ delivered: true })
    await expect(
      dispatchPrompt('s1', 'p5', { epoch: 'e1', sequence: 5 }, { executionHost: 'runtime:env-1' })
    ).resolves.toEqual({ delivered: true })
    await expect(
      api.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        notificationId: 's1:turn',
        attentionKey: 's1:turn',
        worktreeId: 'ws-settle',
        paneKey: chatPaneKey('s1'),
        agentState: 'blocked',
        structuredOrigin: {
          scope,
          sessionId: 's1',
          cause: { kind: 'completion', requestId: 'turn-1' },
          journalCursor: { epoch: 'e1', sequence: 5 }
        }
      })
    ).resolves.toEqual({ delivered: true })

    await expect(
      api.settleStructuredPrompts(scope, 's1', undefined, { epoch: 'e1', sequence: 5 })
    ).resolves.toBeUndefined()
    expect(StubNotification.instances[0]!.close).toHaveBeenCalledOnce()
    for (const kept of StubNotification.instances.slice(1)) {
      expect(kept.close).not.toHaveBeenCalled()
    }

    await expect(
      api.settleStructuredPrompts(scope, 's1', undefined, { epoch: 'e1', sequence: 6 })
    ).resolves.toBeUndefined()
    expect(StubNotification.instances[1]!.close).toHaveBeenCalledOnce()
    for (const stillKept of StubNotification.instances.slice(2)) {
      expect(stillKept.close).not.toHaveBeenCalled()
    }

    await expect(
      api.settleStructuredPrompts(scope, 's1', undefined, { epoch: 'e1', sequence: 5 })
    ).resolves.toBeUndefined()
    await expect(dispatchPrompt('s1', 'late-6', { epoch: 'e1', sequence: 6 })).resolves.toEqual({
      delivered: false,
      reason: 'already-read'
    })
    await expect(dispatchPrompt('s1', 'newer-7', { epoch: 'e1', sequence: 7 })).resolves.toEqual({
      delivered: true
    })
    expect(StubNotification.instances).toHaveLength(7)

    await expect(
      api.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        notificationId: 's1:turn-2',
        attentionKey: 's1:turn-2',
        worktreeId: 'ws-settle',
        paneKey: chatPaneKey('s1'),
        agentState: 'blocked',
        structuredOrigin: {
          scope,
          sessionId: 's1',
          cause: { kind: 'completion', requestId: 'turn-2' },
          journalCursor: { epoch: 'e1', sequence: 5 }
        }
      })
    ).resolves.toEqual({ delivered: true })
    await expect(
      dispatchPrompt('s1', 'p4-late', { epoch: 'e1', sequence: 5 }, { scope: otherScope })
    ).resolves.toEqual({ delivered: true })
    await expect(
      dispatchPrompt(
        's1',
        'p5-late',
        { epoch: 'e1', sequence: 5 },
        { executionHost: 'runtime:env-1' }
      )
    ).resolves.toEqual({ delivered: true })

    await expect(
      api.settleStructuredPrompts(scope, 's1', 'runtime:env-1', { epoch: 'e1', sequence: 5 })
    ).resolves.toBeUndefined()
    await expect(
      dispatchPrompt(
        's1',
        'host-late',
        { epoch: 'e1', sequence: 5 },
        { executionHost: 'runtime:env-1' }
      )
    ).resolves.toEqual({ delivered: false, reason: 'already-read' })
    await expect(
      dispatchPrompt(
        's1',
        'host-other',
        { epoch: 'e1', sequence: 5 },
        { executionHost: 'runtime:env-2' }
      )
    ).resolves.toEqual({ delivered: true })

    await expect(api.structuredChatClosed(chatPaneKey('s1'))).resolves.toBeUndefined()
    await expect(
      dispatchPrompt('s1', 'after-close', { epoch: 'e1', sequence: 1 })
    ).resolves.toEqual({ delivered: false, reason: 'already-read' })
    await expect(dispatchPrompt('s1', 'new-epoch', { epoch: 'e2', sequence: 1 })).resolves.toEqual({
      delivered: true
    })
  })

  it('settles all matching prompts without a cursor and ignores malformed settlement input', async () => {
    setNotificationPreferences({ suppressWhenFocused: false })
    const api = createNotificationsApi()
    const scope = {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: 'ws-nocursor',
      workspaceKind: 'folder' as const
    }
    const otherScope = { ...scope, workspaceId: 'ws-nocursor-other' }
    const dispatchPrompt = (
      sessionId: string,
      promptId: string,
      options: {
        scope?: typeof scope
        executionHost?: NotificationDispatchRequest['executionHost']
      } = {}
    ) =>
      api.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        notificationId: `${sessionId}:${promptId}`,
        attentionKey: `${sessionId}:${promptId}`,
        worktreeId: 'ws-nocursor',
        paneKey: chatPaneKey(sessionId),
        agentState: 'blocked',
        viewedPrompt: true,
        ...(options.executionHost ? { executionHost: options.executionHost } : {}),
        structuredOrigin: {
          scope: options.scope ?? scope,
          sessionId,
          cause: { kind: 'prompt', promptId },
          journalCursor: { epoch: 'e1', sequence: 9 }
        }
      })

    await expect(dispatchPrompt('s1', 'p1')).resolves.toEqual({ delivered: true })
    await expect(dispatchPrompt('s1', 'p2', { executionHost: 'runtime:env-1' })).resolves.toEqual({
      delivered: true
    })
    await expect(dispatchPrompt('s1', 'p3', { scope: otherScope })).resolves.toEqual({
      delivered: true
    })

    await expect(
      Reflect.apply(api.settleStructuredPrompts, api, [{ invalid: true }, 's1'])
    ).resolves.toBeUndefined()
    await expect(
      Reflect.apply(api.settleStructuredPrompts, api, [scope, ''])
    ).resolves.toBeUndefined()
    for (const kept of StubNotification.instances) {
      expect(kept.close).not.toHaveBeenCalled()
    }

    await expect(api.settleStructuredPrompts(scope, 's1')).resolves.toBeUndefined()
    expect(StubNotification.instances[0]!.close).toHaveBeenCalledOnce()
    expect(StubNotification.instances[1]!.close).not.toHaveBeenCalled()
    expect(StubNotification.instances[2]!.close).not.toHaveBeenCalled()

    await expect(dispatchPrompt('s1', 'p4')).resolves.toEqual({ delivered: true })
    await expect(
      Reflect.apply(api.settleStructuredPrompts, api, [scope, 's1', undefined, null])
    ).resolves.toBeUndefined()
    expect(StubNotification.instances[3]!.close).toHaveBeenCalledOnce()

    await expect(
      Reflect.apply(api.settleStructuredPrompts, api, [scope, 's1', 'runtime:env-1', undefined])
    ).resolves.toBeUndefined()
    expect(StubNotification.instances[1]!.close).toHaveBeenCalledOnce()
    expect(StubNotification.instances[2]!.close).not.toHaveBeenCalled()
  })

  it('dismisses by id or pane key and acknowledges read structured notifications', async () => {
    setNotificationPreferences({ terminalBell: true, suppressWhenFocused: false })
    const api = createNotificationsApi()
    await expect(
      api.dispatch({
        source: 'terminal-bell',
        notificationId: 'id-1',
        worktreeId: 'ws-1',
        paneKey: PANE_1,
        terminalTitle: 'one'
      })
    ).resolves.toEqual({ delivered: true })
    await expect(
      api.dispatch({
        source: 'terminal-bell',
        notificationId: 'id-2',
        worktreeId: 'ws-2',
        paneKey: PANE_2,
        terminalTitle: 'two'
      })
    ).resolves.toEqual({ delivered: true })

    await expect(api.dismiss(['id-1'])).resolves.toEqual({ dismissed: 1 })
    expect(StubNotification.instances[0]!.close).toHaveBeenCalledOnce()
    await expect(api.dismiss([], [PANE_2])).resolves.toEqual({ dismissed: 1 })
    expect(StubNotification.instances[1]!.close).toHaveBeenCalledOnce()

    const scope = {
      executionHostId: 'local' as const,
      wslDistro: null,
      workspaceId: 'ws-3',
      workspaceKind: 'folder' as const
    }
    const paneKey = chatPaneKey('session-3')
    await expect(
      api.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        notificationId: 'chat-1',
        worktreeId: 'ws-3',
        paneKey,
        agentState: 'blocked',
        structuredOrigin: {
          scope,
          sessionId: 'session-3',
          cause: { kind: 'prompt', promptId: 'prompt-1' },
          journalCursor: { epoch: 'e1', sequence: 5 }
        }
      })
    ).resolves.toEqual({ delivered: true })
    const staleRead = {
      paneKey,
      sessionId: 'session-3',
      scope,
      observedCursor: { epoch: 'e1', sequence: 4 }
    }
    await expect(api.acknowledgeAttention({ reads: [staleRead] })).resolves.toEqual({
      dismissed: 0
    })
    await expect(api.dismiss([], [paneKey], [staleRead])).resolves.toEqual({ dismissed: 0 })
    expect(StubNotification.instances[2]!.close).not.toHaveBeenCalled()
    await expect(
      api.acknowledgeAttention({
        reads: [
          {
            paneKey,
            sessionId: 'session-3',
            scope,
            observedCursor: { epoch: 'e1', sequence: 6 }
          }
        ]
      })
    ).resolves.toEqual({ dismissed: 1 })
    expect(StubNotification.instances[2]!.close).toHaveBeenCalledOnce()

    await expect(
      api.dispatch({
        source: 'agent-task-complete',
        surface: 'agent-session',
        notificationId: 'chat-2',
        worktreeId: 'ws-3b',
        paneKey,
        agentState: 'blocked',
        structuredOrigin: {
          scope,
          sessionId: 'session-3',
          cause: { kind: 'prompt', promptId: 'prompt-2' },
          journalCursor: { epoch: 'e1', sequence: 5 }
        }
      })
    ).resolves.toEqual({ delivered: true })
    await expect(
      api.dismiss(
        [],
        [paneKey],
        [
          {
            paneKey,
            sessionId: 'session-3',
            scope,
            observedCursor: { epoch: 'e1', sequence: 6 }
          }
        ]
      )
    ).resolves.toEqual({ dismissed: 1 })
    expect(StubNotification.instances[3]!.close).toHaveBeenCalledOnce()

    await expect(
      api.dispatch({
        source: 'terminal-bell',
        notificationId: 'id-4',
        worktreeId: 'ws-4',
        paneKey: PANE_1,
        terminalTitle: 'four'
      })
    ).resolves.toEqual({ delivered: true })
    const fourth = StubNotification.instances[4]!
    fourth.onerror?.()
    await expect(api.dismiss(['id-4'])).resolves.toEqual({ dismissed: 0 })
    expect(fourth.close).not.toHaveBeenCalled()
  })
})
