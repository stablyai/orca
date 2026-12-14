import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ window: null as unknown }))

vi.mock('electron', () => ({
  app: { focus: vi.fn() }
}))

vi.mock('../app-window-registry', () => ({
  appWindowByKey: () => (state.window ? { window: state.window } : null),
  isAppWindowRendererCrashed: () => false
}))

vi.mock('../app-window-routing', () => ({
  ownerOfTab: () => 'main'
}))

vi.mock('../activation/foreground-activation-policy', () => ({
  isBackgroundLaunch: () => true
}))

vi.mock('../activation/focus-existing-window', () => ({
  safelyRevealWindow: vi.fn()
}))

import { workspaceIdentityOf } from '../../../shared/window-ownership/window-claims'
import { selectWorkspaceWithResult } from './workspace-selection'
import { settleWorkspaceActivationReply } from './workspace-activation-reply-router'

class FakeWebContents extends EventEmitter {
  readonly id = 77
  destroyed = false
  isDestroyed = (): boolean => this.destroyed
  constructor(private readonly onSend: (requestId: string) => void) {
    super()
  }
  send = (channel: string, payload: { requestId?: string }): void => {
    if (channel === 'ui:activateWorktree' && payload.requestId) {
      this.onSend(payload.requestId)
    }
  }
}

class FakeWindow extends EventEmitter {
  readonly webContents: FakeWebContents
  destroyed = false
  constructor(onSend: (requestId: string) => void) {
    super()
    this.webContents = new FakeWebContents(onSend)
  }
  isDestroyed = (): boolean => this.destroyed
  isMinimized = (): boolean => false
  restore = (): void => {}
  showInactive = (): void => {}
  focus = (): void => {}
  moveTop = (): void => {}
}

const identity = workspaceIdentityOf('local', 'repo::/work/a')

describe('selectWorkspaceWithResult owner activation reply', () => {
  beforeEach(() => {
    state.window = null
  })
  afterEach(() => {
    state.window = null
  })

  it('returns the owner window activation success', async () => {
    const win = new FakeWindow((requestId) => {
      settleWorkspaceActivationReply(win.webContents, {
        requestId,
        result: { ok: true }
      })
    })
    state.window = win
    await expect(selectWorkspaceWithResult(identity, { awaitActivation: true })).resolves.toEqual({
      ok: true
    })
  })

  it('returns the owner window refusal reason instead of assuming success', async () => {
    const win = new FakeWindow((requestId) => {
      settleWorkspaceActivationReply(win.webContents, {
        requestId,
        result: { ok: false, reason: 'path-blocked' }
      })
    })
    state.window = win
    await expect(selectWorkspaceWithResult(identity, { awaitActivation: true })).resolves.toEqual({
      ok: false,
      reason: 'path-blocked'
    })
  })

  it('ignores replies from a different window', async () => {
    const sent = Promise.withResolvers<string>()
    const win = new FakeWindow((requestId) => sent.resolve(requestId))
    state.window = win
    const opening = selectWorkspaceWithResult(identity, { awaitActivation: true })
    const requestIdSeen = await sent.promise
    settleWorkspaceActivationReply(
      { id: 999 },
      {
        requestId: requestIdSeen,
        result: { ok: false, reason: 'path-blocked' }
      }
    )
    settleWorkspaceActivationReply(win.webContents, {
      requestId: requestIdSeen,
      result: { ok: true }
    })
    await expect(opening).resolves.toEqual({ ok: true })
  })
})
