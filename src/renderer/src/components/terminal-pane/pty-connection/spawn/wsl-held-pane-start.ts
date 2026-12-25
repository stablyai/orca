import { mainStartsPane } from './main-starts-pane'

type HeldPaneSession = Parameters<typeof mainStartsPane>[0]

// Local panes held for a stopped WSL distro whose Start the user pressed, until they reconnected.
const startedByUser = new WeakSet<HeldPaneSession>()

export async function withUserWslStart(
  session: HeldPaneSession,
  reconnect: () => Promise<unknown>
): Promise<void> {
  if (!session.runtimeEnvironmentId) {
    startedByUser.add(session)
  }
  try {
    await reconnect()
  } finally {
    startedByUser.delete(session)
  }
}

/** Lets main's start of the pane boot the distro and wait for it. */
export function userWslStartArgs(session: HeldPaneSession): { wslUserAct?: true } {
  return startedByUser.has(session) ? { wslUserAct: true } : {}
}

/** The reattach timed out on a slow WSL; main's start comes next and shows its own failure. */
export function mainRetriesWslTimeout(session: HeldPaneSession, message: string): boolean {
  return (
    startedByUser.has(session) &&
    message.includes('Legacy WSL auth drain inspect failed (timeout)') &&
    mainStartsPane(session)
  )
}
