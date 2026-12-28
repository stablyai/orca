const running = new Set<string>()

/** The host's changed mark is off meanwhile, although its projects are still on this computer. */
export const isOrcadDeltaMoveRunning = (targetId: string): boolean => running.has(targetId)

export async function whileOrcadDeltaMoveRuns<T>(
  targetId: string,
  move: () => Promise<T>
): Promise<T> {
  running.add(targetId)
  try {
    return await move()
  } finally {
    running.delete(targetId)
  }
}
