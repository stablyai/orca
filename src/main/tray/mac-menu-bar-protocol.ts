import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { spawnProcess } from '@orca/process-host'
export type MenuBarAction = 'open' | 'settings' | 'updates' | 'quit-completely' | 'quit'
export type MenuBarItem = {
  id?: MenuBarAction
  label?: string
  toolTip?: string
  enabled?: boolean
  type?: 'separator'
}
export type MenuBarQACommand =
  | { operation: 'inspect' | 'tracking' }
  | { operation: 'invoke'; action: MenuBarAction }

export type MenuBarSnapshot = {
  images: { scale: number; png: string }[]
  template: boolean
  tooltip: string
  menu: MenuBarItem[]
  /** Left click reports the icon frame (a `click` message) instead of opening the menu. */
  panel?: boolean
}
/** Icon frame in Electron screen coordinates (DIPs, top-left origin). */
export type MenuBarIconBounds = { x: number; y: number; width: number; height: number }
/** Panel mode: a left click with the icon frame, or a right click about to show the classic menu. */
export type MenuBarPanelInput =
  | ({ type: 'click'; sequence: number } & MenuBarIconBounds)
  | { type: 'menu'; sequence: number }
/** A pending state: its menu validates actions, and `build` encodes it only when it is actually sent. */
export type MenuBarState = { menu: MenuBarItem[]; build: () => MenuBarSnapshot }

export const FRAME_LIMIT = 256 * 1024
const ACTIONS = new Set(['open', 'settings', 'updates', 'quit-completely', 'quit'])
type Message =
  | { type: 'ready' }
  | { type: 'applied' | 'applying' | 'deferred' | 'pong'; id: number }
  | { type: 'action'; sequence: number; action: MenuBarAction }
  | MenuBarPanelInput
  | { type: 'qa'; [key: string]: unknown }

// Screen coordinates stay far inside this; anything outside is a corrupt frame, not a display.
const COORDINATE_LIMIT = 1_000_000
const ICON_SIZE_LIMIT = 1_000

function isIconBounds(message: Record<string, unknown>): boolean {
  const { x, y, width, height } = message
  return (
    [x, y].every((v) => typeof v === 'number' && Math.abs(v) < COORDINATE_LIMIT) &&
    [width, height].every((v) => typeof v === 'number' && v > 0 && v < ICON_SIZE_LIMIT)
  )
}

/** Frames are bounded before parsing and actions have a closed command set. */
export class MenuBarOutput {
  private buffer = ''

  read(chunk: string): Message[] {
    this.buffer += chunk
    if (Buffer.byteLength(this.buffer) > FRAME_LIMIT) {
      throw new Error('Oversized menu bar output')
    }
    const messages: Message[] = []
    let newline: number
    while ((newline = this.buffer.indexOf('\n')) !== -1) {
      const message = JSON.parse(this.buffer.slice(0, newline))
      this.buffer = this.buffer.slice(newline + 1)
      if (
        !message ||
        typeof message !== 'object' ||
        !(
          message.type === 'ready' ||
          message.type === 'qa' ||
          ((message.type === 'applied' ||
            message.type === 'applying' ||
            message.type === 'deferred' ||
            message.type === 'pong') &&
            Number.isSafeInteger(message.id) &&
            message.id > 0) ||
          (message.type === 'action' &&
            Number.isSafeInteger(message.sequence) &&
            message.sequence > 0 &&
            ACTIONS.has(message.action)) ||
          (message.type === 'click' &&
            Number.isSafeInteger(message.sequence) &&
            message.sequence > 0 &&
            isIconBounds(message)) ||
          (message.type === 'menu' &&
            Number.isSafeInteger(message.sequence) &&
            message.sequence > 0)
        )
      ) {
        throw new Error('Invalid menu bar output')
      }
      messages.push(message)
    }
    return messages
  }
}

/** Only the startup-gated native QA seam has an outstanding request. */
export class MenuBarQARequest {
  private reply: {
    resolve: (value: unknown) => void
    reject: (error: Error) => void
    timer: ReturnType<typeof setTimeout>
  } | null = null

  request(send: () => void, timeout: () => void): Promise<unknown> {
    if (this.reply) {
      return Promise.reject(new Error('Menu bar QA request already pending'))
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(timeout, 30_000)
      timer.unref()
      this.reply = { resolve, reject, timer }
      send()
    })
  }

  resolve(value: unknown): void {
    if (!this.reply) {
      throw new Error('Unexpected menu bar QA response')
    }
    const reply = this.reply
    clearTimeout(reply.timer)
    this.reply = null
    reply.resolve(value)
  }

  reject(): void {
    if (!this.reply) {
      return
    }
    clearTimeout(this.reply.timer)
    this.reply.reject(new Error('Menu bar helper retired'))
    this.reply = null
  }
}

export type MenuBarProcessOptions = {
  onAction: (action: MenuBarAction) => void
  /** Left click in panel mode, with the icon's screen frame. */
  onClick?: (bounds: MenuBarIconBounds) => void
  /** Right/control click in panel mode, just before the helper pops up the classic menu. */
  onMenuOpen?: () => void
  onCreated?: () => void
  /** True once a helper shows the icon, false when that helper exits. */
  onOwnerChange?: (owned: boolean) => void
  /** 'fallback': the helper can't start, use the in-process icon; 'off': started helpers keep failing. */
  onUnavailable?: (reason: 'fallback' | 'off') => void
  spawn?: typeof spawnProcess
  qa?: boolean
  executable?: string
}

/** One helper process and what it has been sent and has applied. */
export type MenuBarGeneration = {
  child: ChildProcessWithoutNullStreams
  exited: Promise<void>
  retired: boolean
  ready: boolean
  output: MenuBarOutput
  sentRevision: number
  /** The last snapshot written to this helper; an equal one is not sent again. */
  sentText: string | null
  appliedRevision: number
  sequence: number
  probe: number | null
  /** The open menu holds the outstanding update; its UI thread still answers probes. */
  deferred: boolean
  hung: boolean
  started: number
}

export function deliverPanelInput(
  input: MenuBarPanelInput,
  options: Pick<MenuBarProcessOptions, 'onClick' | 'onMenuOpen'>
): void {
  if (input.type === 'menu') {
    options.onMenuOpen?.()
    return
  }
  const { x, y, width, height } = input
  options.onClick?.({ x, y, width, height })
}
