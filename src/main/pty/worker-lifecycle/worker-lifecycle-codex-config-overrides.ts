type ConfigOptions = {
  serverName: string
  required: Set<string>
  unsupported: () => never
  collision: () => never
}

function configOverride(value: string, options: ConfigOptions): void {
  const { serverName, required, unsupported, collision } = options
  const equals = value.indexOf('=')
  if (equals < 1) {
    collision()
  }
  const key = value.slice(0, equals).trim()
  if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(key)) {
    collision()
  }
  const segments = key.split('.')
  if (segments[0] === 'profile' || segments[0] === 'profiles') {
    unsupported()
  }
  if (segments[0] === 'mcp_servers' && (segments.length === 1 || segments[1] === serverName)) {
    collision()
  }
  if (
    key === 'sandbox_workspace_write.network_access' &&
    value.slice(equals + 1).trim() === 'false'
  ) {
    if (required.has('network')) {
      unsupported()
    }
    required.add('network')
    return
  }
  if (key === 'approvals_reviewer' && ['user', '"user"'].includes(value.slice(equals + 1).trim())) {
    return
  }
  if (
    (key === 'check_for_update_on_startup' && value.slice(equals + 1).trim() === 'false') ||
    (key === 'disable_paste_burst' && value.slice(equals + 1).trim() === 'true')
  ) {
    return
  }
  if (
    segments[0] !== 'mcp_servers' &&
    ![
      'model_reasoning_effort',
      'model_reasoning_summary',
      'model_verbosity',
      'personality'
    ].includes(key)
  ) {
    unsupported()
  }
}

const tools = new Set(['worker_done', 'heartbeat', 'check', 'ask', 'ask_resume', 'receipt'])
const approveValues = new Set(['approve', '"approve"', "'approve'"])

/** Strip only validated tool approvals from the policy probe, before the host server exists. */
export function createWorkerLifecycleConfigOverrides(
  args: readonly string[],
  options: ConfigOptions
) {
  const { serverName, collision } = options
  const approved = new Set<string>()
  const omitted = new Set<number>()
  return {
    visit(value: string, first: number, last = first): void {
      const equals = value.indexOf('=')
      const segments = value.slice(0, equals).trim().split('.')
      if (
        equals < 1 ||
        segments.length !== 5 ||
        segments[0] !== 'mcp_servers' ||
        segments[1] !== serverName ||
        segments[2] !== 'tools' ||
        !tools.has(segments[3]) ||
        segments[4] !== 'approval_mode' ||
        !approveValues.has(value.slice(equals + 1).trim())
      ) {
        configOverride(value, options)
        return
      }
      if (approved.has(segments[3])) {
        collision()
      }
      approved.add(segments[3])
      for (let index = first; index <= last; index++) {
        omitted.add(index)
      }
    },
    probeArguments(promptIndex = -1): string[] {
      return args.filter((_, index) => index !== promptIndex && !omitted.has(index))
    }
  }
}
