import { syncNativeChatDraftImageReservations } from './mobile-native-chat-draft-image-reservations'

// Operations capture this object: hand-back redirects it; Cancel removes its right to publish.
export class MobileNativeChatDraftDestination {
  private redirectedTo: MobileNativeChatDraftDestination | null = null
  private open = true

  constructor(private readonly initialScope: string) {}

  get scope(): string {
    return this.redirectedTo?.scope ?? this.initialScope
  }

  get active(): boolean {
    return this.open && (this.redirectedTo?.active ?? true)
  }

  /** End of any redirect chain, used to index reservations on the active target destination. */
  get terminal(): MobileNativeChatDraftDestination {
    return this.redirectedTo?.terminal ?? this
  }

  redirect(to: MobileNativeChatDraftDestination): void {
    this.redirectedTo = to
    syncNativeChatDraftImageReservations(this, to.terminal)
  }

  close(): void {
    this.open = false
    syncNativeChatDraftImageReservations(this)
  }
}
