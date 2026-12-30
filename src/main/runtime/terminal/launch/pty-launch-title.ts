import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

/** Spawn completion must not give a launch label newer authority than titles received in flight,
 *  while an explicit caller `--title` stays recorded as the manual title (#12303). */
export function seedPtyLaunchTitle(
  pty: RuntimePtyWorktreeRecord,
  title: string | null | undefined,
  observedAt: { sequence: number; epochMs: number },
  setManagementTitle: (title: string, observedAt: number) => void
): void {
  const explicitTitle = title?.trim() || null
  if (explicitTitle) {
    pty.manualTitle = explicitTitle
  }
  if (Math.max(pty.titleUpdatedAt ?? 0, pty.lastOscTitleAt ?? 0) > observedAt.sequence) {
    return
  }
  pty.title = explicitTitle
  pty.titleUpdatedAt = explicitTitle ? observedAt.sequence : null
  pty.titleObservedAtEpochMs = explicitTitle ? observedAt.epochMs : null
  if (explicitTitle) {
    setManagementTitle(explicitTitle, observedAt.sequence)
  }
}
