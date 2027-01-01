/** Homes last seen on their way to another computer, so one that is gone then reads as moved, not deleted. */
const moving = new Set<string>()

export function noteBotHomeMoving(worktreeId: string, isMoving: boolean): void {
  if (isMoving) {
    moving.add(worktreeId)
  } else {
    moving.delete(worktreeId)
  }
}

export const wasBotHomeMoving = (worktreeId: string): boolean => moving.has(worktreeId)
