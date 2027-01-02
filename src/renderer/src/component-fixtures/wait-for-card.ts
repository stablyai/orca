/** Waits for a lazy corner card and its entrance, for a fixture's `interact`. */
export async function waitForCard(frame: HTMLElement): Promise<void> {
  for (let tries = 0; tries < 60 && !frame.querySelector('[data-slot="card"]'); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  if (!frame.querySelector('[data-slot="card"]')) {
    throw new Error('Notification card did not render within three seconds')
  }
  const ending = document
    .getAnimations()
    .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
  await Promise.allSettled(ending.map((animation) => animation.finished))
}
