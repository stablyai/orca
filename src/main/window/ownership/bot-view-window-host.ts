import { randomUUID } from 'node:crypto'
import type { BrowserWindow, ipcMain } from 'electron'
import {
  OWNERSHIP_GET_BOT_VIEW_STATE_CHANNEL,
  OWNERSHIP_OPEN_BOT_VIEW_CHANNEL,
  OWNERSHIP_SAVE_BOT_VIEW_STATE_CHANNEL,
  OWNERSHIP_UPDATE_BOT_VIEW_TITLE_CHANNEL,
  createInitialBotViewPayload,
  parseBotViewTarget,
  parseBotViewWindowPayload,
  type BotViewTarget,
  type BotViewWindowPayload,
  type OpenBotViewResult
} from '../../../shared/window-ownership/bot-view-window'
import type {
  WindowBoundsRect,
  WindowDropPoint
} from '../../../shared/window-ownership/window-ownership-contracts'
import type { NativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { scheduleRebuildAppMenu } from '../../menu/app-menu-rebuild-scheduler'
import { appWindowByKey, windowOfSender } from '../app-window-registry'
import { appWindowList } from '../window-list/app-window-list-coordinator'
import type { SecondaryAppWindowKind } from '../window-list/window-list-types'
import { seedAndResolveNewSecondaryWindowBounds } from './secondary-full-window-opener'

export type OpenBotViewWindowOptions = {
  readonly dropPoint?: WindowDropPoint
  readonly bounds?: WindowBoundsRect | null
}

export type BotViewWindowHost = {
  openBotView(target: BotViewTarget, options?: OpenBotViewWindowOptions): OpenBotViewResult
  getBotViewState(windowKey: string): BotViewWindowPayload | null
  saveBotViewState(windowKey: string, payload: BotViewWindowPayload): boolean
  updateBotViewTitle(windowKey: string, title: string): boolean
}

let activeBotViewWindowHost: BotViewWindowHost | null = null

export function getActiveBotViewWindowHost(): BotViewWindowHost | null {
  return activeBotViewWindowHost
}

export function createBotViewWindowHost(deps: {
  readonly openSecondaryFullWindow: (args: {
    readonly kind: SecondaryAppWindowKind
    readonly windowKey: string
    readonly title?: string | null
    readonly bounds?: WindowBoundsRect | null
    readonly maximized?: boolean
    readonly fullScreen?: boolean
    readonly showOnReady: boolean
  }) => BrowserWindow
  readonly nativeSettings: NativeSettingsProjection | null
}): BotViewWindowHost & { dispose(): void } {
  const { openSecondaryFullWindow, nativeSettings } = deps

  const host: BotViewWindowHost = {
    openBotView(target, options) {
      const windowKey = randomUUID()
      const payload = createInitialBotViewPayload(target)
      try {
        const resolvedBounds = seedAndResolveNewSecondaryWindowBounds({
          kind: 'bot-view',
          windowKey,
          dropPoint: options?.dropPoint,
          requestedBounds: options?.bounds,
          nativeSettings
        })
        appWindowList.setWindowPayload(windowKey, payload)
        openSecondaryFullWindow({
          kind: 'bot-view',
          windowKey,
          title: target.title ?? null,
          bounds: resolvedBounds,
          showOnReady: true
        })
        return { ok: true, windowKey }
      } catch (error) {
        appWindowList.ui.clear(windowKey)
        appWindowList.setWindowPayload(windowKey, undefined)
        console.warn('[window-ownership] Failed to open bot-view window:', error)
        return { ok: false, code: 'open_failed' }
      }
    },

    getBotViewState(windowKey) {
      const entry = appWindowByKey(windowKey)
      if (entry && entry.kind !== 'bot-view') {
        return null
      }
      return parseBotViewWindowPayload(appWindowList.getWindowPayload(windowKey))
    },

    saveBotViewState(windowKey, payload) {
      const entry = appWindowByKey(windowKey)
      if (!entry || entry.kind !== 'bot-view') {
        return false
      }
      appWindowList.setWindowPayload(windowKey, payload)
      return true
    },

    updateBotViewTitle(windowKey, title) {
      const entry = appWindowByKey(windowKey)
      if (!entry || entry.kind !== 'bot-view' || entry.window.isDestroyed()) {
        return false
      }
      const trimmed = title.trim()
      const nextTitle = trimmed.length > 0 ? trimmed : 'Orca'
      if (entry.window.getTitle() !== nextTitle) {
        entry.window.setTitle(nextTitle)
        scheduleRebuildAppMenu()
      }
      return true
    }
  }

  activeBotViewWindowHost = host

  return {
    ...host,
    dispose: () => {
      if (activeBotViewWindowHost === host) {
        activeBotViewWindowHost = null
      }
    }
  }
}

export function registerBotViewWindowIpc(
  bindHandler: <T extends Parameters<typeof ipcMain.handle>[1]>(
    channel: string,
    handler: T
  ) => void,
  assertFullTrust: (channel: string, sender: Electron.WebContents) => void,
  botViewHost?: BotViewWindowHost
): void {
  bindHandler(
    OWNERSHIP_OPEN_BOT_VIEW_CHANNEL,
    (event, rawTarget: unknown, options?: OpenBotViewWindowOptions): OpenBotViewResult => {
      assertFullTrust(OWNERSHIP_OPEN_BOT_VIEW_CHANNEL, event.sender)
      const target = parseBotViewTarget(rawTarget)
      return target && botViewHost
        ? botViewHost.openBotView(target, options)
        : { ok: false, code: 'invalid_target' }
    }
  )

  bindHandler(OWNERSHIP_GET_BOT_VIEW_STATE_CHANNEL, (event) => {
    assertFullTrust(OWNERSHIP_GET_BOT_VIEW_STATE_CHANNEL, event.sender)
    const entry = windowOfSender(event.sender)
    return entry?.kind === 'bot-view' && botViewHost
      ? botViewHost.getBotViewState(entry.windowKey)
      : null
  })

  bindHandler(OWNERSHIP_SAVE_BOT_VIEW_STATE_CHANNEL, (event, rawPayload: unknown): boolean => {
    assertFullTrust(OWNERSHIP_SAVE_BOT_VIEW_STATE_CHANNEL, event.sender)
    const entry = windowOfSender(event.sender)
    const payload = parseBotViewWindowPayload(rawPayload)
    return entry?.kind === 'bot-view' && botViewHost && payload
      ? botViewHost.saveBotViewState(entry.windowKey, payload)
      : false
  })

  bindHandler(OWNERSHIP_UPDATE_BOT_VIEW_TITLE_CHANNEL, (event, rawTitle: unknown): boolean => {
    assertFullTrust(OWNERSHIP_UPDATE_BOT_VIEW_TITLE_CHANNEL, event.sender)
    const entry = windowOfSender(event.sender)
    return entry?.kind === 'bot-view' && botViewHost && typeof rawTitle === 'string'
      ? botViewHost.updateBotViewTitle(entry.windowKey, rawTitle)
      : false
  })
}
