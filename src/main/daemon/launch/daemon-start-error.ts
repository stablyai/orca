import type { DaemonStartFailureCause } from '#shared/telemetry/schemas/daemon-start-failure'

/** A failed start that names its cause for telemetry. */
export class DaemonStartError extends Error {
  constructor(
    readonly startFailureCause: DaemonStartFailureCause,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
  }
}
