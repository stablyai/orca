import { localizeWslDistroHoldText } from '@/runtime/hosts/wsl/wsl-distro-hold-copy'

const MAX_SHOWN_ERRORS = 8

/** Why remembered: one outage repeats its error many times, and the pane shows it once. */
export class ShownErrors {
  private readonly messages = new Set<string>()

  constructor(private readonly onError: (localizedMessage: string) => void) {}

  has(message: string): boolean {
    return this.messages.has(message)
  }

  show(message: string): void {
    if (this.messages.has(message)) {
      return
    }
    while (this.messages.size >= MAX_SHOWN_ERRORS) {
      const oldest = this.messages.values().next().value
      if (typeof oldest !== 'string') {
        break
      }
      this.messages.delete(oldest)
    }
    this.messages.add(message)
    this.onError(localizeWslDistroHoldText(message))
  }

  takeRecovered(): string[] {
    const recovered = [...this.messages]
    this.messages.clear()
    return recovered
  }

  /** One message, or all of them. */
  dismiss(message?: string): void {
    if (message === undefined) {
      this.messages.clear()
    } else {
      this.messages.delete(message)
    }
  }
}
