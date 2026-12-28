import { OrchestrationError } from '../orchestration-error'

/** A headless `orca serve` (a pod) has no desktop settings; its operator turns the fleet on here. */
export const WORKER_FLEET_ENV = 'ORCA_WORKER_FLEET'

type WorkerFleetSettings = { experimentalWorkerFleet?: boolean } | null | undefined

export type WorkerFleetHost = {
  parts: { host: { requireStore?: () => { getSettings(): WorkerFleetSettings } } }
}

/** The worker fleet's switch, read on each use so turning it off stops what checks it next. */
export function workerFleetOn(
  settings: () => WorkerFleetSettings,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env[WORKER_FLEET_ENV] === '1') {
    return true
  }
  try {
    return settings()?.experimentalWorkerFleet === true
  } catch {
    return false
  }
}

export function isWorkerFleetOn(
  runtime: WorkerFleetHost,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return workerFleetOn(() => runtime.parts.host.requireStore?.().getSettings(), env)
}

export const WORKER_FLEET_OFF_CODE = 'worker_fleet_off'

/** Refuses a fleet action while the switch is off, naming what to turn on. */
export function refuseWhenWorkerFleetOff(runtime: WorkerFleetHost, what: string): void {
  if (!isWorkerFleetOn(runtime)) {
    throw new OrchestrationError(
      WORKER_FLEET_OFF_CODE,
      `${what} is part of the worker fleet, which is off on this Orca. Turn on Settings > Experimental > Worker fleet (${WORKER_FLEET_ENV}=1 for orca serve). No effects were applied.`,
      { effectsApplied: false }
    )
  }
}
