import type { WslMoveBlocker } from '#shared/wsl-move/wsl-move-driver-types'

/** Blockers that name terminal panes, which the user can go to and stop. */
const PANE_BLOCKERS = new Set<WslMoveBlocker['kind']>([
  'agent-working',
  'process-running',
  'agent-not-resumable'
])

/** The terminals no later check can read either, so only closing them helps. */
export function wslMovePanesToClose({ causes = {} }: WslMoveBlocker): string[] {
  return Object.keys(causes).filter((id) => ['no_shell', 'shared_key'].includes(causes[id]))
}

/** The terminal the user can go to and end; undefined where there is none to show. */
export function wslMoveBlockingPane(blocker: WslMoveBlocker): string | undefined {
  if (blocker.chats) {
    return undefined
  }
  return PANE_BLOCKERS.has(blocker.kind) ? blocker.ids[0] : wslMovePanesToClose(blocker)[0]
}
