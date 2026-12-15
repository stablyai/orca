export function createEditFollowAdmission() {
  let generation = 0
  let threshold = Number.POSITIVE_INFINITY
  let sequence = -1

  return {
    arm(now: number) {
      generation++
      threshold = now
      sequence = -1
    },
    pause() {
      generation++
      threshold = Number.POSITIVE_INFINITY
    },
    admit(completedAt: number, position: number): (() => boolean) | null {
      if (!Number.isFinite(completedAt) || completedAt <= threshold || position <= sequence) {
        return null
      }
      const admittedGeneration = generation
      sequence = position
      return () => admittedGeneration === generation && sequence === position
    }
  }
}
