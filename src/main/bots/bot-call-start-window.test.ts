import { afterEach, describe, expect, it, vi } from 'vitest'
import { guardDesktopSurface } from '../runtime/client/events/window-relay-guard'
import {
  setRuntimeDesktopSurface,
  type RuntimeDesktopSurface
} from '../runtime/construction/runtime-desktop-surface'
import { startBotCallInChatWindow } from './bot-call-start-window'

describe('startBotCallInChatWindow', () => {
  afterEach(() => {
    setRuntimeDesktopSurface(null)
  })

  function installGuardedSurface() {
    const sent: { windowId: number; channel: string; payload: unknown }[] = []
    const raw: RuntimeDesktopSurface = {
      showNotification: () => true,
      hasWindow: () => true,
      hasLiveRenderer: () => true,
      windowIdOfKey: (key) => (key === 'main' ? 7 : null),
      sendToWindow: (windowId, channel, payload) => {
        sent.push({ windowId, channel, payload })
        return true
      },
      requestRenderer: vi.fn()
    }
    const guarded = guardDesktopSurface(raw, {
      heldPty: () => false,
      heldPage: () => false
    })
    setRuntimeDesktopSurface(guarded)
    return sent
  }

  const stub = {
    resolveWorkspaceIdentity: (id: string) => id,
    windowOwnership: {
      groups: {
        ownerOfTab: () => 'main'
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startBotCallInChatWindow reads only these two fields.
  const runtime = stub as unknown as Parameters<typeof startBotCallInChatWindow>[0]

  it('delivers bots:startCall through the desktop relay guard for the owner workspace', () => {
    const sent = installGuardedSurface()
    expect(
      startBotCallInChatWindow(runtime, 'folder:bot-home', {
        sessionId: 'chat-1',
        greeting: 'Hi'
      })
    ).toBe(true)
    expect(sent).toEqual([
      {
        windowId: 7,
        channel: 'bots:startCall',
        payload: { sessionId: 'chat-1', greeting: 'Hi', worktreeId: 'folder:bot-home' }
      }
    ])
  })

  it('refuses bots:startCall aimed at a teammate workspace', () => {
    const sent = installGuardedSurface()
    expect(() =>
      startBotCallInChatWindow(runtime, 'person:home:bot:usr_mate', { sessionId: 'chat-1' })
    ).toThrow(/window_relay_refused/)
    expect(sent).toEqual([])
  })
})
