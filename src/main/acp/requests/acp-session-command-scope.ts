// Security boundary: capability-tiered command scope classifier for session-scoped ACP approvals.
// Only single commands parsed by tokenizeSimpleCommand with allowlisted subcommands qualify.
import { tokenizeSimpleCommand } from './acp-simple-command-tokenizer'

const SAFE_EXECUTABLE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const SAFE_SUBCOMMAND_TOKEN = /^[a-z][a-z0-9-]*$/

const GIT_READ_SUBCOMMANDS = new Set(
  'status diff log show rev-parse rev-list ls-files ls-tree blame grep describe merge-base shortlog check-ignore'.split(
    ' '
  )
)
const GO_READ_SUBCOMMANDS = new Set('test vet list doc version'.split(' '))

const GH_READ_SUBCOMMANDS = new Set([
  'pr view',
  'pr list',
  'pr checks',
  'pr diff',
  'pr status',
  'issue view',
  'issue list',
  'issue status',
  'run view',
  'run list',
  'run watch',
  'release view',
  'release list',
  'repo view',
  'repo list',
  'workflow list',
  'workflow view',
  'search issues',
  'search prs',
  'search code',
  'search repos',
  'search commits'
])

const GH_WORKFLOW_SUBCOMMANDS = new Set([
  'run rerun',
  'run cancel',
  'workflow run',
  'pr create',
  'pr edit',
  'pr comment',
  'pr ready',
  'pr reopen',
  'pr review',
  'issue create',
  'issue edit',
  'issue comment',
  'issue reopen'
])

const GIT_RESTRICTED_FLAGS = new Set(
  'c d e f o u w x config dir prefix eval output output-file outputfile ext-diff textconv no-index open-files-in-pager upload-pack receive-pack script-shell userconfig globalconfig fix write update delete force web'.split(
    ' '
  )
)
const GO_RESTRICTED_FLAGS = new Set(
  'c d e f o u w x exec toolexec vettool overlay cpuprofile memprofile coverprofile blockprofile mutexprofile trace outputdir config dir prefix eval output output-file outputfile manifest-path target-dir fix write update delete force'.split(
    ' '
  )
)
const GH_COMMON_RESTRICTED_FLAGS = new Set(
  'hostname w web o output output-file outputfile d dir clobber'.split(' ')
)
const GH_WORKFLOW_RESTRICTED_FLAGS = new Set([
  ...GH_COMMON_RESTRICTED_FLAGS,
  'body-file',
  'file',
  'input'
])
const GH_API_MUTATING_FLAGS = new Set(['f', 'field', 'raw-field', 'input'])
const GH_API_READ_METHODS = new Set(['get', 'head'])

export type ExecuteCommandScope = {
  readonly group: readonly [string, ':read' | ':workflow']
  readonly implied: readonly (readonly [string, ':read'])[]
}

function hasRestrictedFlags(
  tokens: readonly string[],
  startIndex: number,
  restricted: ReadonlySet<string>,
  options: { allowCombinedShort?: boolean; stripTestPrefix?: boolean; blockUppercaseF?: boolean }
): boolean {
  for (let index = startIndex; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (!token.startsWith('-') || token === '-' || token === '--') {
      continue
    }
    if (!options.allowCombinedShort && /^-[^-].+/.test(token)) {
      return true
    }
    if (/^-[oO]/.test(token)) {
      return true
    }
    if (options.blockUppercaseF && (token === '-F' || token.startsWith('-F='))) {
      return true
    }
    const rawFlag = token.split('=', 1)[0]!
    const lowerFlag = rawFlag.toLowerCase().replace(/^-+/, '')
    const canonicalFlag = options.stripTestPrefix ? lowerFlag.replace(/^test\./, '') : lowerFlag
    if (restricted.has(canonicalFlag)) {
      return true
    }
  }
  return false
}

function isReadOnlyGhApi(tokens: readonly string[]): boolean {
  if (hasRestrictedFlags(tokens, 2, GH_COMMON_RESTRICTED_FLAGS, { blockUppercaseF: true })) {
    return false
  }
  for (let index = 2; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (!token.startsWith('-') || token === '-' || token === '--') {
      continue
    }
    const eqIndex = token.indexOf('=')
    const rawFlag = eqIndex === -1 ? token : token.slice(0, eqIndex)
    const canonical = rawFlag.toLowerCase().replace(/^-+/, '')
    if (GH_API_MUTATING_FLAGS.has(canonical)) {
      return false
    }
    if (rawFlag === '-X' || canonical === 'method') {
      const value = eqIndex === -1 ? tokens[index + 1] : token.slice(eqIndex + 1)
      if (!value || !GH_API_READ_METHODS.has(value.toLowerCase())) {
        return false
      }
      if (eqIndex === -1) {
        index += 1
      }
    }
  }
  return true
}

/** Classifies a single shell command into a safe capability tier and its implied tiers, or null. */
export function safeExecuteCommandScope(
  command: string,
  platform: NodeJS.Platform = process.platform
): ExecuteCommandScope | null {
  const tokens = tokenizeSimpleCommand(command, platform)
  if (!tokens || tokens.length < 2) {
    return null
  }
  const executable = tokens[0]!
  if (!SAFE_EXECUTABLE_TOKEN.test(executable)) {
    return null
  }
  const baseExec = executable.toLowerCase().replace(/\.exe$/, '')
  const sub1 = tokens[1]!
  if (!SAFE_SUBCOMMAND_TOKEN.test(sub1)) {
    return null
  }
  if (baseExec === 'git') {
    if (
      !GIT_READ_SUBCOMMANDS.has(sub1) ||
      hasRestrictedFlags(tokens, 2, GIT_RESTRICTED_FLAGS, {})
    ) {
      return null
    }
    return { group: [executable, ':read'], implied: [] }
  }
  if (baseExec === 'go') {
    if (
      !GO_READ_SUBCOMMANDS.has(sub1) ||
      hasRestrictedFlags(tokens, 2, GO_RESTRICTED_FLAGS, {
        allowCombinedShort: true,
        stripTestPrefix: true
      })
    ) {
      return null
    }
    return { group: [executable, ':read'], implied: [] }
  }
  if (baseExec === 'gh') {
    if (sub1 === 'api') {
      return tokens.length >= 3 && isReadOnlyGhApi(tokens)
        ? { group: [executable, ':read'], implied: [] }
        : null
    }
    const sub2 = tokens[2]
    if (!sub2 || !SAFE_SUBCOMMAND_TOKEN.test(sub2)) {
      return null
    }
    const pair = `${sub1} ${sub2}`
    if (GH_READ_SUBCOMMANDS.has(pair)) {
      return hasRestrictedFlags(tokens, 3, GH_COMMON_RESTRICTED_FLAGS, {})
        ? null
        : { group: [executable, ':read'], implied: [] }
    }
    if (GH_WORKFLOW_SUBCOMMANDS.has(pair)) {
      return hasRestrictedFlags(tokens, 3, GH_WORKFLOW_RESTRICTED_FLAGS, {
        blockUppercaseF: true
      })
        ? null
        : { group: [executable, ':workflow'], implied: [[executable, ':read']] }
    }
  }
  return null
}

/** Extracts a safe capability-tiered `[executable, tier]` prefix for simple commands, or null. */
export function safeExecuteCommandPrefix(
  command: string,
  platform: NodeJS.Platform = process.platform
): readonly string[] | null {
  return safeExecuteCommandScope(command, platform)?.group ?? null
}
