export const SHELL_LIFECYCLE_FRAME_PREFIX = '\x1b]777;orca-shell-lifecycle;'
export const MAX_SHELL_LIFECYCLE_FRAME_LENGTH = 512
const PHASES = ['prompt', 'running', 'unknown']

function sequenceAndPhasePrefix(input: string): boolean {
  const separator = input.indexOf(';')
  return (
    /^\d*$/.test(separator === -1 ? input : input.slice(0, separator)) &&
    (separator === -1 || PHASES.some((phase) => phase.startsWith(input.slice(separator + 1))))
  )
}

function privatePayloadSuffix(body: string, prefix: string): boolean {
  if (PHASES.some((phase) => phase.endsWith(body))) {
    return true
  }
  const separator = body.lastIndexOf(';')
  if (separator === -1 || !PHASES.includes(body.slice(separator + 1))) {
    return false
  }
  const before = body.slice(0, separator)
  const sequenceStart = before.lastIndexOf(';')
  return sequenceStart === -1
    ? /^\d*$/.test(before)
    : prefix.endsWith(before.slice(0, sequenceStart + 1)) &&
        /^\d+$/.test(before.slice(sequenceStart + 1))
}

// Native eviction removes an oldest prefix; only the first retained frame can be truncated.
export function filterShellLifecycleGap(input: string, binding: string): string | null {
  if (input.startsWith(SHELL_LIFECYCLE_FRAME_PREFIX)) {
    return input
  }
  if (input.startsWith('\\')) {
    return input.slice(1)
  }
  const prefix = `${SHELL_LIFECYCLE_FRAME_PREFIX}${binding};`
  const bel = input.indexOf('\x07'),
    st = input.indexOf('\x1b\\')
  const end = bel === -1 ? st : st === -1 ? bel : Math.min(bel, st)
  if (end >= 0) {
    return end <= MAX_SHELL_LIFECYCLE_FRAME_LENGTH &&
      privatePayloadSuffix(input.slice(0, end), prefix)
      ? input.slice(end + (end === st ? 2 : 1))
      : input
  }
  if (input.length > MAX_SHELL_LIFECYCLE_FRAME_LENGTH) {
    return input
  }
  const candidate = input.endsWith('\x1b') ? input.slice(0, -1) : input
  if (sequenceAndPhasePrefix(candidate)) {
    return null
  }
  for (const phase of PHASES) {
    for (let start = 0; start < phase.length; start++) {
      if (phase.slice(start).startsWith(candidate)) {
        return null
      }
    }
  }
  for (let start = 0; start < prefix.length; start++) {
    const suffix = prefix.slice(start)
    if (
      suffix.startsWith(candidate) ||
      (candidate.startsWith(suffix) && sequenceAndPhasePrefix(candidate.slice(suffix.length)))
    ) {
      return null
    }
  }
  return input
}
