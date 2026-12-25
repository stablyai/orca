import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  normalizeNativeChatAppshotShortcut,
  type NativeChatAppshotPayload,
  type NativeChatAppshotUnavailableReason
} from '#shared/native-chat/appshot/native-chat-appshot'
import { nativeChatAppshotPayloadFromPick } from './native-chat-appshot-pick'

type AppshotSettings = Pick<
  GlobalSettings,
  'nativeChatAppshotEnabled' | 'nativeChatAppshotShortcut'
>

export type NativeChatAppshotDeps = {
  /** macOS 14+ on a local desktop session; the helper refuses background launches itself. */
  supported: () => boolean
  register: (accelerator: string, run: () => void) => boolean
  unregister: (accelerator: string) => void
  /** Opens the helper's window picker; resolves with its raw result. Aborting closes the overlay. */
  pick: (signal: AbortSignal) => Promise<unknown>
  /** False when no chat window is open to take the image. */
  hasRecipient: () => boolean
  /** Delivers to the window whose chat was used last; false when there is none to take it. */
  send: (payload: NativeChatAppshotPayload) => boolean
  /** Tells the person outside the app windows that no chat can take the image. */
  notifyNoChat: () => void
}

function unavailableReason(error: unknown): NativeChatAppshotUnavailableReason {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
  if (code === 'computer_use_disabled') {
    return 'team'
  }
  if (code === 'permission_denied' || code === 'not_permitted') {
    return 'permissions'
  }
  return 'helper'
}

/** Owns the opt-in global shortcut and runs at most one user-triggered window pick at a time. */
export class NativeChatAppshotController {
  private registered: string | null = null
  private running: AbortController | null = null

  constructor(private readonly deps: NativeChatAppshotDeps) {}

  apply(settings: AppshotSettings): void {
    const wanted =
      settings.nativeChatAppshotEnabled === true && this.deps.supported()
        ? normalizeNativeChatAppshotShortcut(settings.nativeChatAppshotShortcut)
        : null
    if (wanted === this.registered) {
      return
    }
    this.release()
    if (wanted && this.deps.register(wanted, () => void this.trigger())) {
      this.registered = wanted
    } else if (wanted) {
      console.warn('[appshot] shortcut is taken by another app:', wanted)
    }
  }

  /** Closes an open picker without attaching anything (lock, suspend, quit, or disable). It counts as
   *  running until its pick settles, so a quick second press never opens a second picker beside it. */
  cancel(): void {
    this.running?.abort()
  }

  dispose(): void {
    this.release()
  }

  private release(): void {
    this.cancel()
    if (this.registered) {
      this.deps.unregister(this.registered)
      this.registered = null
    }
  }

  async trigger(): Promise<void> {
    // A second press while the overlay is open is ignored; Escape in the overlay cancels.
    if (this.running || !this.registered) {
      return
    }
    if (!this.deps.hasRecipient()) {
      this.deps.notifyNoChat()
      return
    }
    const controller = new AbortController()
    this.running = controller
    try {
      const payload = nativeChatAppshotPayloadFromPick(await this.deps.pick(controller.signal))
      if (payload && !controller.signal.aborted && !this.deps.send(payload)) {
        this.deps.notifyNoChat()
      }
    } catch (error) {
      const failure = { kind: 'unavailable', reason: unavailableReason(error) } as const
      if (!controller.signal.aborted && !this.deps.send(failure)) {
        this.deps.notifyNoChat()
      }
    } finally {
      this.running = null
    }
  }
}
