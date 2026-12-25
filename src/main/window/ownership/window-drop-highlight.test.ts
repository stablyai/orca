import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  type BotWindowClaim,
  type WindowOwnershipSnapshot
} from '../../../shared/window-ownership/window-claims'
import {
  OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL,
  type WindowDropHighlight
} from '../../../shared/window-ownership/window-ownership-contracts'
import {
  registerAppWindow,
  resetAppWindowRegistryForTests,
  type AppWindowKind
} from '../app-window-registry'
import { throwLikeDestroyed } from './destroyed-window.test-fixture'
import { createWindowDropHighlightCoordinator } from './window-drop-highlight'

vi.mock('electron', () => ({ BrowserWindow: { getFocusedWindow: () => null } }))

let nextWcId = 100

function addWindow(args: {
  windowKey: string
  kind: AppWindowKind
  bounds: { x: number; y: number; width: number; height: number }
  minimized?: boolean
}) {
  const sent: unknown[] = []
  const labels: unknown[] = []
  const payloads: unknown[] = []
  let destroyed = false
  let crashed = false
  const webContents = Object.assign(new EventEmitter(), {
    id: nextWcId++,
    isDestroyed: () => destroyed,
    isCrashed: () => crashed,
    send: (ch: string, payload: (WindowDropHighlight & { label?: unknown }) | null) => {
      if (ch === OWNERSHIP_DROP_HIGHLIGHT_CHANGED_CHANNEL) {
        payloads.push(payload)
        sent.push(payload && payload.state)
        if (payload && 'label' in payload) {
          labels.push(payload.label)
        }
      }
    }
  })
  const win = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => destroyed,
    isFocused: () => false,
    isMinimized: () => args.minimized ?? false,
    isVisible: () => true,
    getBounds: () => args.bounds,
    closeNow: () => {
      if (destroyed) {
        return
      }
      destroyed = true
      throwLikeDestroyed(win)
      throwLikeDestroyed(webContents)
      win.emit('closed')
      webContents.emit('destroyed')
    },
    crashRenderer: () => {
      crashed = true
      webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only the BrowserWindow subset implemented on the stub above
  const entry = registerAppWindow(win as unknown as BrowserWindow, {
    kind: args.kind,
    restore: 'window-list',
    windowKey: args.windowKey
  })
  return { entry, win, sent, labels, payloads }
}

const HOST = LOCAL_EXECUTION_HOST_ID
const BOT_A: BotWindowClaim = {
  kind: 'bot',
  hostId: HOST,
  homeWorkspaceKey: 'folder:bot-a',
  botId: 'bot-a'
}
const BOT_B: BotWindowClaim = {
  kind: 'bot',
  hostId: HOST,
  homeWorkspaceKey: 'folder:bot-b',
  botId: 'bot-b'
}

describe('window-drop-highlight', () => {
  beforeEach(() => {
    resetAppWindowRegistryForTests()
    nextWcId = 100
  })

  afterEach(() => {
    resetAppWindowRegistryForTests()
  })

  it('stops naming the dragged item once the target window gets a shared bot', () => {
    const main = addWindow({
      windowKey: MAIN_WINDOW_KEY,
      kind: 'main',
      bounds: { x: 0, y: 0, width: 800, height: 600 }
    })
    const target = addWindow({
      windowKey: 'win-bot',
      kind: 'bot',
      bounds: { x: 800, y: 0, width: 800, height: 600 }
    })
    let claims: WindowOwnershipSnapshot['claims'] = [{ windowKey: 'win-bot', claims: [BOT_B] }]
    let shown = false
    let onShownChanged = (): void => {}
    const coordinator = createWindowDropHighlightCoordinator({
      core: {
        currentClaimsSnapshot: () => ({ claims, ownerByWorkspace: {} }),
        isWindowClosing: () => false,
        isTransferring: () => false
      },
      floatingRow: {
        isShownFor: () => shown,
        setOutcome: () => {},
        onShownChanged: (listener) => {
          onShownChanged = listener
          return () => {}
        }
      }
    })
    const shared = { ...BOT_A, hostId: 'runtime:shared-bot-SHAREID' } as const
    const label = { kind: 'name', name: 'Release Notes' } as const
    coordinator.update(main.entry, {
      x: 900,
      y: 200,
      detaches: true,
      items: [{ claim: BOT_A }],
      label
    })
    expect(target.payloads.at(-1)).toEqual({ state: 'allowed', label })

    claims = [{ windowKey: 'win-bot', claims: [BOT_B, shared] }]
    coordinator.claimsChanged()
    coordinator.update(main.entry, { x: 901, y: 200, detaches: true })
    expect(target.payloads.at(-1)).toEqual({ state: 'allowed' })

    claims = [{ windowKey: 'win-bot', claims: [BOT_B] }]
    coordinator.claimsChanged()
    shown = true
    coordinator.update(main.entry, {
      x: 902,
      y: 200,
      detaches: true,
      items: [{ claim: BOT_A }],
      label
    })
    claims = [{ windowKey: 'win-bot', claims: [BOT_B, shared] }]
    shown = false
    onShownChanged()
    expect(target.payloads.at(-1)).toEqual({ state: 'allowed' })
    coordinator.dispose()
  })
})
