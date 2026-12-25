export type AppshotWindow = { webContentsId: number; crashed: boolean }

/** Which window takes an Appshot: the one whose chat was used last. If that window is gone there is no
 *  recipient, so the image never lands in another chat. Before any chat was used, the focused window decides. */
export class NativeChatAppshotRecipient<T extends AppshotWindow> {
  private lastChatWindowId: number | null = null

  constructor(
    private readonly windows: () => readonly T[],
    private readonly focused: () => T | null
  ) {}

  chatUsed(webContentsId: number): void {
    if (this.windows().some((window) => window.webContentsId === webContentsId)) {
      this.lastChatWindowId = webContentsId
    }
  }

  current(): T | null {
    const id = this.lastChatWindowId
    const window =
      id === null
        ? this.focused()
        : (this.windows().find((candidate) => candidate.webContentsId === id) ?? null)
    return window && !window.crashed ? window : null
  }
}
