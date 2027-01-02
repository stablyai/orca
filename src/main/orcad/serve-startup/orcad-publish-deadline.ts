import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '#shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'

const TICK_MS = 1_000
/** The only wait in this step that is not a plain file write is the terminal self-test, which gives up after 3 s. */
const PUBLISH_TICKS = 60
/** Starts the log line of such an exit; a desktop finds it there. */
export const ORCAD_NOT_PUBLISHED_MESSAGE = 'The server did not publish its port within'

/**
 * Nobody can reach a managed server that never publishes its port, so it must not stay. Counts turns of a live
 * event loop, not time: a slow disk, a paused process or a sleeping host blocks the loop and uses up nothing.
 */
export async function publishWithinDeadline<T>(
  build: () => Promise<T>,
  publish: (built: T) => Promise<void>,
  onExpired: () => void,
  env: NodeJS.ProcessEnv = process.env
): Promise<T> {
  const buildAndPublish = async (): Promise<T> => {
    const built = await build()
    await publish(built)
    return built
  }
  // Unmanaged, standard output may be a pipe that its reader rightly leaves full. Measured with Bun on Linux only.
  if (
    process.platform !== 'linux' ||
    !process.versions.bun ||
    !env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]
  ) {
    return buildAndPublish()
  }
  const expired = Promise.withResolvers<never>()
  let ticks = 0
  const timer = setInterval(() => {
    ticks += 1
    if (ticks === PUBLISH_TICKS) {
      clearInterval(timer)
      expired.reject(new Error(`${ORCAD_NOT_PUBLISHED_MESSAGE} ${PUBLISH_TICKS} s`))
      onExpired()
    }
  }, TICK_MS)
  try {
    return await Promise.race([buildAndPublish(), expired.promise])
  } finally {
    clearInterval(timer)
  }
}
