// Release a composed launch's resources when a later composition step fails.

function hasRelease(launch: unknown): launch is { release: () => unknown } {
  return (
    typeof launch === 'object' &&
    launch !== null &&
    'release' in launch &&
    typeof launch.release === 'function'
  )
}

export async function withLaunchRelease<T>(launch: unknown, run: () => Promise<T> | T): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (hasRelease(launch)) {
      try {
        await launch.release()
      } catch {
        // Cleanup must not mask the rejection that stopped the launch.
      }
    }
    throw error
  }
}
