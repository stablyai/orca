const GIT_VALUE_FLAGS = new Set([
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--exec-path',
  '--super-prefix',
  '--list-cmds'
])

function isGitExecutableToken(token: string): boolean {
  const cleaned = token.replace(/^["'`(]+|["'`):,;]+$/g, '').toLowerCase()
  const slash = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'))
  const base = slash === -1 ? cleaned : cleaned.slice(slash + 1)
  return base === 'git' || base === 'git.exe'
}

function stripArgPunctuation(token: string): string {
  const stripped = token.replace(/^["'`(]+/, '').replace(/[.,;:"'`)}\]]+$/g, '')
  if (stripped.length > 0) {
    return stripped
  }
  const core = token
    .replace(/^["'`(]+/, '')
    .replace(/(?:["'`),;:\]}]+[.,;:"'`)}\]]*|["'`),;:\]}]+)$/, '')
    .replace(/[,;:]+$/, '')
  return core === '.' ? '.' : ''
}

function isCurrentDirectoryPathspec(arg: string): boolean {
  if (!arg.startsWith('.')) {
    return false
  }
  return arg
    .split(/[\\/]+/)
    .filter((segment) => segment.length > 0)
    .every((segment) => segment === '.')
}

type SegmentGitTriggers = {
  lastHard: number
  lastCleanForce: number
  lastBranchDelete: number
  lastCheckoutDot: number
}

function scanSegmentGitTriggers(tokens: readonly string[], start: number): SegmentGitTriggers {
  let lastHard = -1
  let lastCleanForce = -1
  let lastBranchDelete = -1
  let lastCheckoutDot = -1
  let prev = ''
  for (let k = start; k < tokens.length; k++) {
    const arg = stripArgPunctuation(tokens[k])
    if (arg.toLowerCase() === '--hard') {
      lastHard = k
    }
    if (/^-[a-z]*f[a-z]*$/i.test(arg) || arg.toLowerCase() === '--force') {
      lastCleanForce = k
    }
    if (arg === '-D') {
      lastBranchDelete = k
    }
    if (prev === '--' && isCurrentDirectoryPathspec(arg)) {
      lastCheckoutDot = k - 1
    }
    prev = arg
  }
  return { lastHard, lastCleanForce, lastBranchDelete, lastCheckoutDot }
}

/** Linear-time scanner for restricted `git` subcommands past arbitrary global options (no ReDoS). */
export function hasRestrictedGitCommand(text: string): boolean {
  for (const segment of text.split(/[\r\n;|&]+/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean)
    let triggers: SegmentGitTriggers | null = null
    for (let i = 0; i < tokens.length; i++) {
      if (!isGitExecutableToken(tokens[i])) {
        continue
      }
      let j = i + 1
      while (j < tokens.length && tokens[j].startsWith('-')) {
        j += GIT_VALUE_FLAGS.has(tokens[j].toLowerCase()) ? 2 : 1
      }
      if (j >= tokens.length) {
        break
      }
      const sub = stripArgPunctuation(tokens[j]).toLowerCase()
      if (sub === 'push' || sub === 'rebase') {
        return true
      }
      if (sub === 'reset' || sub === 'clean' || sub === 'branch' || sub === 'checkout') {
        triggers ??= scanSegmentGitTriggers(tokens, j + 1)
        if (
          (sub === 'reset' && triggers.lastHard > j) ||
          (sub === 'clean' && triggers.lastCleanForce > j) ||
          (sub === 'branch' && triggers.lastBranchDelete > j) ||
          (sub === 'checkout' && triggers.lastCheckoutDot > j)
        ) {
          return true
        }
      }
      i = isGitExecutableToken(tokens[j]) ? j - 1 : j
    }
  }
  return false
}
