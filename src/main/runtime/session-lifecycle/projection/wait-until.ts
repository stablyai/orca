/** Resolves true once `check` does, polling for up to `waitMs` (0: one look). */
export async function waitUntil(check: () => boolean, waitMs: number): Promise<boolean> {
  const deadline = Date.now() + waitMs
  while (!check()) {
    if (Date.now() >= deadline) {
      return false
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return true
}
