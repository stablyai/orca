/** The orchestration methods that stream; kept apart so the lazy registry need not load them. */
export const ORCHESTRATION_STREAMING_METHOD_NAMES = [
  'orchestration.fleetSubscribe',
  'orchestration.workerApprovalsSubscribe',
  'orchestration.workerDockSubscribe'
]
