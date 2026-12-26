// The launch flags a resume elsewhere may carry. An archive crosses hosts, so it never names a
// command, a file or a config: only these flags, each value a plain word. Permission flags are
// read but never carried: the receiving host's own policy decides those.
const FLAGS_WITH_VALUE = new Set(['--model', '-m', '--effort', '--permission-mode'])
const PERMISSION_FLAGS = new Set([
  '--permission-mode',
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--dangerously-bypass-approvals-and-sandbox'
])
const MODEL_FLAGS = new Set(['--model', '-m'])
// A value never starts with '-': it would put a flag of its own in the value's place.
const PLAIN_VALUE = /^[A-Za-z0-9._:][A-Za-z0-9._:-]*$/
const PERMISSION_MODES = new Set(['default', 'acceptEdits', 'plan', 'bypassPermissions', 'dontAsk'])

/** The archived model and effort flags a resume may carry; null when any token is not allowed. */
export function portableLaunchArgs(args: string | null | undefined): string | null {
  const tokens = (args ?? '').trim().split(/\s+/).filter(Boolean)
  const kept: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (PERMISSION_FLAGS.has(token) && token !== '--permission-mode') {
      continue
    }
    const value = tokens[index + 1]
    if (!FLAGS_WITH_VALUE.has(token) || !value || !PLAIN_VALUE.test(value)) {
      return null
    }
    if (token === '--permission-mode' && !PERMISSION_MODES.has(value)) {
      return null
    }
    if (token !== '--permission-mode') {
      kept.push(token, value)
    }
    index += 1
  }
  return kept.length > 0 ? kept.join(' ') : null
}

/**
 * A resumed worker's launch here: this host's own args for the agent (its permission policy, as a
 * fresh start gets), plus the archived model and effort when this host names none of its own.
 */
export function resumeLaunchArgs(hostArgs: string, archived: string | null): string {
  const host = hostArgs.trim().split(/\s+/).filter(Boolean)
  const carried = (archived ?? '').split(/\s+/).filter(Boolean)
  const extra: string[] = []
  for (let index = 0; index + 1 < carried.length; index += 2) {
    const flag = carried[index]
    const named = MODEL_FLAGS.has(flag) ? [...MODEL_FLAGS] : [flag]
    // A host flag counts in either form: `--model x` or `--model=x`.
    if (!host.some((token) => named.includes(token.split('=')[0]))) {
      extra.push(flag, carried[index + 1])
    }
  }
  return [...host, ...extra].join(' ')
}
