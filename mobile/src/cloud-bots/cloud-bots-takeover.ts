import type { RunDetail } from '../../../src/shared/cloud-bots/cloud-bots-run-wire'
import type { Translate } from '../i18n/mobile-i18n'

// A task whose workspace a person took over is worked on in the Orca app on a computer: the phone
// has no terminal or editor for it, and opening the workspace means holding the takeover there.

/** Tasks whose workspace someone has taken over, or is taking over (the bot is being fenced). */
export function takenOverTaskKeys(run: Pick<RunDetail, 'workspaces'>): ReadonlySet<string> {
  return new Set(
    run.workspaces
      .filter(
        (workspace) =>
          workspace.takeoverState === 'active' ||
          workspace.takeoverState === 'fencing' ||
          workspace.writer.holder === 'human'
      )
      .map((workspace) => workspace.taskKey)
  )
}

/** The Tasks section's footer when any task is taken over, else null. */
export function takenOverFooter(takenOver: ReadonlySet<string>, t: Translate): string | null {
  return takenOver.size > 0
    ? t(
        'cloudBots.task.takenOverFooter',
        'A task here was taken over. Open its workspace in the Orca app on your computer.'
      )
    : null
}
