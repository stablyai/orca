export function stopQuitService(name: string, stop: () => void): void {
  try {
    stop()
  } catch (error) {
    console.error(`[quit] Failed to stop ${name}:`, error)
  }
}
