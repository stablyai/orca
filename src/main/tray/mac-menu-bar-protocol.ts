import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { spawnProcess } from '@orca/process-host'
export type MenuBarStaticAction =
  | 'open'
  | 'open-activity'
  | 'settings'
  | 'updates'
  | 'quit-completely'
  | 'quit'
export type MenuBarDynamicAction = `unread:${number}` | `working:${number}`
export type MenuBarAction = MenuBarStaticAction | MenuBarDynamicAction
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
  title: string
  tooltip: string
  menu: MenuBarItem[]
}
/** A pending state: its menu validates actions, and `build` encodes it only when it is actually sent. */
export type MenuBarState = {
  menu: MenuBarItem[]
  build: () => MenuBarSnapshot
  /** Stable routing identity for dynamic rows; prevents equal-label reorders from deduplicating and rebinding an open menu. */
  targetSignature?: string
  /** Resolves an action against the menu snapshot that was actually applied in the helper. */
  onAction?: (action: MenuBarAction) => void
}

export const FRAME_LIMIT = 256 * 1024
const STATIC_ACTIONS = new Set<string>([
  'open',
  'open-activity',
  'settings',
  'updates',
  'quit-completely',
  'quit'
])
const DYNAMIC_ACTION_PATTERN = /^(?:unread|working):([0-9]|1[0-5])$/

export function isMenuBarAction(value: unknown): value is MenuBarAction {
  return (
    typeof value === 'string' && (STATIC_ACTIONS.has(value) || DYNAMIC_ACTION_PATTERN.test(value))
  )
}
type Message =
  | { type: 'ready' }
  | { type: 'applied' | 'applying' | 'deferred' | 'pong'; id: number }
  | { type: 'action'; sequence: number; action: MenuBarAction }
  | { type: 'qa'; [key: string]: unknown }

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
            isMenuBarAction(message.action))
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
  /** Target identity signature of `sentText`; paired with `sentText` for deduplication. */
  sentTargetSignature: string
  /** State currently in flight to the helper; becomes `appliedState` on `applied`. */
  sentState: MenuBarState | null
  /** State currently displayed by the helper; clicks resolve against this even while a newer update is deferred. */
  appliedState: MenuBarState | null
  appliedRevision: number
  sequence: number
  probe: number | null
  /** The open menu holds the outstanding update; its UI thread still answers probes. */
  deferred: boolean
  hung: boolean
  started: number
}
