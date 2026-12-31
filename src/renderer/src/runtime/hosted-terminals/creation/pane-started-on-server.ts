/** Panes this window asked main or a paired server to start, which it only ever attaches to. */
const startedOnServer = new Set<string>()

export function notePaneStartedOnServer(leafId: string | undefined): void {
  if (leafId) {
    startedOnServer.add(leafId)
    // A tab first opened later shows a shell that is no longer starting.
    setTimeout(() => startedOnServer.delete(leafId), 60_000)
  }
}

/** True once per start. */
export function takePaneStartedOnServer(leafId: string): boolean {
  return startedOnServer.delete(leafId)
}
