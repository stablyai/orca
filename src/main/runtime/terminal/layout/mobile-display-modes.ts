export type MobileDisplayModesHost = {
  defaultsToDesktop(ptyId: string): boolean
  /** A phone is subscribed, in its leave grace, or still holds the terminal's fit. */
  isPhonePresent(ptyId: string): boolean
}

/** Whether each terminal keeps desktop width or fits the phone, and which choice of that is newest. */
export class MobileDisplayModes {
  // Desktop mode prevents mobile fit until a deliberate gesture; 'desktop-restore-hold' is cleared by explicit mobile open.
  private readonly modes = new Map<string, 'auto' | 'desktop' | 'desktop-restore-hold'>()
  private readonly choices = new Map<string, symbol>()
  // Explicit Desktop width pins keyed by stable paneKey so sleep/wake and restarts preserve them.
  private readonly pinnedDesktopPaneKeys = new Set<string>()

  constructor(private readonly host: MobileDisplayModesHost) {}

  choose(ptyId: string, mode: 'auto' | 'desktop'): void {
    this.choices.set(ptyId, Symbol())
    this.commit(ptyId, mode)
  }

  commit(ptyId: string, mode: 'auto' | 'desktop'): void {
    if (mode === 'auto' && this.defaultMode(ptyId) === 'auto') {
      this.modes.delete(ptyId)
    } else {
      this.modes.set(ptyId, mode)
    }
  }

  holdForDesktopRestore(ptyId: string): void {
    this.choices.set(ptyId, Symbol())
    if (this.modes.get(ptyId) === 'desktop') {
      return
    }
    if (this.defaultMode(ptyId) === 'desktop') {
      this.modes.delete(ptyId)
    } else {
      this.modes.set(ptyId, 'desktop-restore-hold')
    }
  }

  /** An explicit mobile open or claim ends the hold; false when none stood. */
  releaseDesktopRestoreHold(ptyId: string): boolean {
    return this.modes.get(ptyId) === 'desktop-restore-hold' && this.modes.delete(ptyId)
  }

  get(ptyId: string): 'auto' | 'desktop' {
    const stored = this.modes.get(ptyId)
    return stored === 'desktop-restore-hold' ? 'desktop' : (stored ?? this.defaultMode(ptyId))
  }

  private defaultMode(ptyId: string): 'auto' | 'desktop' {
    return this.host.defaultsToDesktop(ptyId) ? 'desktop' : 'auto'
  }

  // A fresh phone view starts passive unless Desktop is explicitly pinned.
  // Phones still present or in their leave grace keep the earlier claim, as before.
  resetForFreshViewer(ptyId: string): void {
    if (
      this.defaultMode(ptyId) === 'desktop' &&
      this.modes.get(ptyId) !== 'desktop' &&
      !this.host.isPhonePresent(ptyId)
    ) {
      this.modes.delete(ptyId)
    }
  }

  isPinnedToDesktop(ptyId: string): boolean {
    return this.modes.get(ptyId) === 'desktop'
  }

  restorePinnedDesktop(ptyId: string): void {
    if (!this.modes.has(ptyId)) {
      this.modes.set(ptyId, 'desktop')
    }
  }

  setPanePinnedDesktop(paneKey: string | null, pinned: boolean): void {
    if (!paneKey) {
      return
    }
    if (pinned) {
      this.pinnedDesktopPaneKeys.add(paneKey)
    } else {
      this.pinnedDesktopPaneKeys.delete(paneKey)
    }
  }

  restorePinnedDesktopForPane(ptyId: string, paneKey: string | null): void {
    if (paneKey && this.pinnedDesktopPaneKeys.has(paneKey)) {
      this.restorePinnedDesktop(ptyId)
    }
  }

  forgetPinnedDesktopPanes(
    paneKeys: Iterable<string | null>,
    shouldKeep?: (paneKey: string) => boolean
  ): void {
    for (const paneKey of paneKeys) {
      if (paneKey && !shouldKeep?.(paneKey)) {
        this.pinnedDesktopPaneKeys.delete(paneKey)
      }
    }
  }

  currentChoice(ptyId: string): symbol | undefined {
    return this.choices.get(ptyId)
  }

  /** The standing choice, or a new one, that a pending fit must still match when it lands. */
  holdChoice(ptyId: string): symbol {
    const choice = this.choices.get(ptyId) ?? Symbol()
    this.choices.set(ptyId, choice)
    return choice
  }

  forget(ptyId: string): void {
    this.modes.delete(ptyId)
    this.choices.delete(ptyId)
  }
}
