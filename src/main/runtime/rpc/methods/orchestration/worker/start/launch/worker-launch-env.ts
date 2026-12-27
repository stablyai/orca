import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

type LaunchEnv = Readonly<Record<string, string>>

/** An older server drops `env` unread, which would start the worker under the wrong credentials. */
export function assertWorkerLaunchEnvSupported(
  env: LaunchEnv | undefined,
  supported: boolean,
  serverName: string
): void {
  if (env && !supported) {
    throw new OrchestrationError(
      'capability_unsupported',
      `Connected server ${serverName} does not support worker-start --env. Update Orca on that server, or start the worker without it. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}

/** Names only: the Dispatch record outlives the worker, and its values may be secrets. */
export function launchEnvNames(env: LaunchEnv | undefined): { envNames?: string[] } {
  return env ? { envNames: Object.keys(env) } : {}
}

/** A new agent continuing an earlier worker starts without its variables, whose values were not kept. */
export function missingLaunchEnvWarning(
  db: Pick<OrchestrationDb, 'workerDispatches'>,
  earlierDispatchId: string | undefined,
  env: LaunchEnv | undefined
): string | undefined {
  const earlier = earlierDispatchId && db.workerDispatches.getWorkerDispatch(earlierDispatchId)
  if (!earlier) {
    return undefined
  }
  // Windows reads names that differ only in case as one variable.
  const fold = (name: string): string => (process.platform === 'win32' ? name.toUpperCase() : name)
  const passed = new Set(Object.keys(env ?? {}).map(fold))
  const missing = recordedEnvNames(earlier.start_options).filter((name) => !passed.has(fold(name)))
  return missing.length > 0
    ? `Dispatch ${earlierDispatchId} started with --env ${missing.join(', ')}; this worker started without ${missing.length === 1 ? 'it' : 'them'}, because Orca does not keep the values. Pass --env again if it needs ${missing.length === 1 ? 'it' : 'them'}.`
    : undefined
}

function recordedEnvNames(startOptions: string): string[] {
  try {
    const options: unknown = JSON.parse(startOptions)
    const names =
      options && typeof options === 'object' && 'envNames' in options ? options.envNames : undefined
    return Array.isArray(names) ? names.filter((name) => typeof name === 'string') : []
  } catch {
    return []
  }
}
