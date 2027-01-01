import { windowHearsPty } from '../runtime/client/events/window-relay-guard'
import { resolvePtyHolderWindow } from '../runtime/terminal/pty/pty-window-holder-bridge'
import type { TerminalSideEffectBatch } from '#shared/terminal/output/terminal-side-effect-facts'
import { EventEmitter } from 'node:events'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type {
  BackendDocumentBinding,
  BackendDocumentRetirement
} from '#shared/backend/backend-service-contract'
import type { BackendStreamFrame } from '#shared/backend/backend-terminal-port-contract'
import type { PtyIpcSession } from '../ipc/pty/session'
import type { PtyRendererDelivery, PtyWebContents } from '../runtime/terminal/pty/pty-host-bindings'
import type {
  PtyWindowDeliverySlot,
  MainHeldPtyInputSegment
} from '../ipc/pty/delivery/pty-window-holder'
import type { BackendAdoptedPtys } from './backend-adopted-ptys'
import type { WindowOwnershipPtyPort } from '../runtime/window-ownership/window-ownership-ports'

type Entry = {
  binding: BackendDocumentBinding
  slot: PtyWindowDeliverySlot
  events: EventEmitter
  retired: boolean
}

export class BackendTerminalDocumentRegistry implements WindowOwnershipPtyPort {
  private readonly windowsByKey = new Map<string, Entry>()
  private readonly bySender = new Map<number, Entry>()
  private readonly pendingAdmissions = new Map<number, Set<() => void>>()

  constructor(
    private readonly session: PtyIpcSession,
    private readonly adopted?: BackendAdoptedPtys
  ) {
    session.runtime?.parts.output.setDesktopTerminalConsumerAvailable(false)
  }

  admit(binding: BackendDocumentBinding, send: (frame: BackendStreamFrame) => boolean): void {
    if (binding.trust !== 'full' || binding.role !== 'main') {
      return
    }
    const { webContentsId, windowKey } = binding
    const previous = this.windowsByKey.get(windowKey)
    const holders = this.session.ptyWindowHolders
    if (previous) {
      this.onRetire(previous.binding, 'replaced')
    }
    const events = new EventEmitter()
    const isDestroyed = (): boolean => this.bySender.get(webContentsId)?.binding !== binding
    const window: PtyRendererDelivery = {
      isDestroyed,
      isFocused: () => false,
      isMinimized: () => false,
      isVisible: () => !isDestroyed(),
      webContents: Object.assign(events, {
        id: webContentsId,
        isDestroyed,
        send(channel: string, payload?: unknown) {
          if (isDestroyed() || !send({ t: 'pty', c: channel, p: payload })) {
            throw new Error('Terminal document is unavailable.')
          }
        }
      })
    }
    const entry: Entry = { binding, events, retired: false, slot: holders.registerWindow(window) }
    this.bySender.set(webContentsId, entry)
    this.windowsByKey.set(windowKey, entry)
    this.session.runtime?.parts.output.setDesktopTerminalConsumerAvailable(true)
    if (windowKey === MAIN_WINDOW_KEY) {
      this.session.setDefaultWindow(window)
    }
    if (previous) {
      for (const id of holders.getExplicitPtyIdsForSlot(previous.slot)) {
        this.session.movePtyToWindow(id, window)
      }
      holders.removeSlot(previous.slot)
    }
    if (windowKey !== MAIN_WINDOW_KEY) {
      this.session.runtime?.parts.window.windowOwnership.syncWindowPtyHolders(windowKey)
    }
    this.adopted?.recordAll()
    this.pendingAdmissions.get(webContentsId)?.forEach((finish) => finish())
  }

  whenAdmitted(senderId: number, signal: AbortSignal): Promise<void> {
    if (this.bySender.has(senderId) || signal.aborted) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const pending = this.pendingAdmissions.get(senderId) ?? new Set<() => void>()
      this.pendingAdmissions.set(senderId, pending)
      const finish = (): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', finish)
        pending.delete(finish)
        if (pending.size === 0) {
          this.pendingAdmissions.delete(senderId)
        }
        resolve()
      }
      const timer = setTimeout(finish, 5_000)
      pending.add(finish)
      signal.addEventListener('abort', finish, { once: true })
    })
  }

  onRetire(binding: BackendDocumentBinding, reason: BackendDocumentRetirement['reason']): void {
    const entry = this.windowsByKey.get(binding.windowKey)
    if (entry?.binding !== binding) {
      return
    }
    this.bySender.delete(binding.webContentsId)
    this.session.runtime?.parts.output.setDesktopTerminalConsumerAvailable(this.bySender.size > 0)
    if (reason === 'closed') {
      this.windowsByKey.delete(binding.windowKey)
      entry.events.emit('destroyed')
    } else if (!entry.retired) {
      entry.retired = true
      entry.events.emit('render-process-gone')
      entry.events.emit('did-finish-load')
    }
  }

  closeRetired(documentId: string): void {
    for (const entry of this.windowsByKey.values()) {
      if (entry.retired && entry.binding.id === documentId) {
        this.onRetire(entry.binding, 'closed')
        return
      }
    }
  }

  sender(id: number, binding?: BackendDocumentBinding): PtyWebContents | undefined {
    const entry = this.bySender.get(id)
    if (binding && entry?.binding !== binding) {
      return undefined
    }
    return entry?.slot.webContents
  }

  getSettings() {
    return this.session.store?.getSettings()
  }

  windowKeyOfSender(sender: PtyWebContents): string | null {
    const entry = this.bySender.get(sender.id)
    return entry?.slot.webContents === sender ? entry.binding.windowKey : null
  }

  resolveFullTrustWindowOfSender(
    sender: Pick<PtyWebContents, 'id' | 'isDestroyed'>
  ): PtyRendererDelivery | null {
    const slot = this.bySender.get(sender.id)?.slot
    return slot?.webContents === sender ? slot.window : null
  }

  isHeldBy(id: string, windowKey: string): boolean {
    const entry = this.windowsByKey.get(windowKey)
    return Boolean(
      entry && !entry.retired && this.session.ptyWindowHolders.resolveLiveSlot(id) === entry.slot
    )
  }

  movePtyToWindow(
    id: string,
    key: string,
    heldInput?: readonly MainHeldPtyInputSegment[]
  ): boolean {
    const opts = heldInput && heldInput.length > 0 ? { heldInput } : undefined
    const entry = this.windowsByKey.get(key)
    const moved =
      entry && !entry.retired
        ? this.session.movePtyToWindow(id, entry.slot.window, opts)
        : key === MAIN_WINDOW_KEY &&
          this.session.movePtyToWindow(id, null, { ...opts, allowUnheldFallback: true })
    if (moved) {
      this.adopted?.record(id)
    }
    return moved
  }

  bindPtyToWindow(id: string, key: string): void {
    this.movePtyToWindow(id, key)
  }
  clearPtyHolder(id: string): void {
    this.session.ptyWindowHolders.clearHolder(id)
  }
  onOwnersSettled(): void {
    this.adopted?.noteWindowsSettled()
  }

  dispose(): void {
    for (const pending of this.pendingAdmissions.values()) {
      pending.forEach((finish) => finish())
    }
    for (const entry of this.windowsByKey.values()) {
      this.onRetire(entry.binding, 'closed')
    }
  }
}

export function sendTerminalSideEffects(batch: TerminalSideEffectBatch): boolean {
  if (!windowHearsPty(batch.ptyId)) {
    return false
  }
  const window = resolvePtyHolderWindow(batch.ptyId)
  window?.webContents.send('pty:sideEffect', batch)
  return !!window
}
