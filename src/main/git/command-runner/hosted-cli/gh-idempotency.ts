import {
  findGhApiEndpoint,
  GH_API_VALUE_FLAGS,
  parseGhApiShortValueFlag
} from './gh-rate-limit-breaker'

const NON_IDEMPOTENT_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE'])
// Write verbs cannot be safely retried after an uncertain response.
const NON_IDEMPOTENT_GH_VERBS = new Set([
  'create',
  'edit',
  'update',
  'delete',
  'close',
  'reopen',
  'merge',
  'comment',
  'review',
  'ready',
  'lock',
  'unlock',
  'pin',
  'unpin',
  'transfer',
  'develop'
])

const GRAPHQL_MUTATION_KEYWORD = /(?:^|[\s,}])mutation(?:[\s,({@]|$)/

function stripGraphQlCommentsAndStrings(query: string): string {
  // Replace strings and comments with spaces, honoring GraphQL \""" block-string escapes.
  return query.replace(/"""(?:\\"""|[\s\S])*?"""|"(?:\\.|[^"\\\r\n])*"|#[^\r\n]*/g, ' ')
}

export function graphqlQueryIsMutation(query: string): boolean {
  return GRAPHQL_MUTATION_KEYWORD.test(stripGraphQlCommentsAndStrings(query).toLowerCase())
}

/** A part of a call that matters for retrying it. `value` is undefined when the call ends after the flag. */
type GhCallPart =
  | { kind: 'method'; value: string | undefined }
  | { kind: 'input' }
  | { kind: 'field'; value: string | undefined; typed: boolean }
  | { kind: 'bareQuery'; value: string }

type ReadGhArg = { part: GhCallPart | null; usesNext: boolean }

function readLongFlag(arg: string, next: string | undefined): ReadGhArg | null {
  const equals = arg.indexOf('=')
  const usesNext = equals === -1
  const value = usesNext ? next : arg.slice(equals + 1)
  switch (usesNext ? arg : arg.slice(0, equals)) {
    case '--method':
      return { part: { kind: 'method', value }, usesNext }
    case '--input':
      return { part: { kind: 'input' }, usesNext }
    case '--field':
      return { part: { kind: 'field', value, typed: true }, usesNext }
    case '--raw-field':
      return { part: { kind: 'field', value, typed: false }, usesNext }
    default:
      return null
  }
}

function readShortApiFlag(arg: string, next: string | undefined): ReadGhArg | null {
  const shortFlag = parseGhApiShortValueFlag(arg)
  if (!shortFlag) {
    return null
  }
  const usesNext = shortFlag.inlineValue === undefined
  const value = usesNext ? next : shortFlag.inlineValue
  switch (shortFlag.flag) {
    case 'X':
      return { part: { kind: 'method', value }, usesNext }
    case 'F':
      return { part: { kind: 'field', value, typed: true }, usesNext }
    case 'f':
      return { part: { kind: 'field', value, typed: false }, usesNext }
    default:
      return { part: null, usesNext }
  }
}

function readGhArg(arg: string, next: string | undefined, isApi: boolean): ReadGhArg {
  const longFlag = readLongFlag(arg, next)
  if (longFlag) {
    return longFlag
  }
  if (isApi) {
    const shortFlag = readShortApiFlag(arg, next)
    if (shortFlag) {
      return shortFlag
    }
    // Skip values of other long value-taking `gh api` flags (e.g. `--jq -Xfoo`).
    if (GH_API_VALUE_FLAGS.has(arg)) {
      return { part: null, usesNext: true }
    }
  } else if (arg === '-X') {
    return { part: { kind: 'method', value: next }, usesNext: true }
  }
  return {
    part: arg.startsWith('query=') ? { kind: 'bareQuery', value: arg } : null,
    usesNext: false
  }
}

function readGhCall(args: string[], isApi: boolean): GhCallPart[] {
  const parts: GhCallPart[] = []
  for (let i = 0; i < args.length && args[i] !== '--'; i++) {
    const { part, usesNext } = readGhArg(args[i], args[i + 1], isApi)
    if (part) {
      parts.push(part)
    }
    if (usesNext) {
      i++
    }
  }
  return parts
}

function graphQlQueryOf(part: GhCallPart): string | null {
  if (part.kind === 'method' || part.kind === 'input' || !part.value?.startsWith('query=')) {
    return null
  }
  return part.value.slice('query='.length)
}

/** Whether this part alone shows a write, or a GraphQL query that cannot be read here. */
function partBlocksRetry(part: GhCallPart): boolean {
  if (part.kind === 'method') {
    return part.value !== undefined && NON_IDEMPOTENT_METHODS.has(part.value.toUpperCase())
  }
  const query = graphQlQueryOf(part)
  if (query === null) {
    return false
  }
  // Stdin/file GraphQL queries cannot be inspected statically; require explicit `idempotent: true`.
  const isUnreadable = part.kind === 'field' && part.typed && query.startsWith('@')
  return isUnreadable || graphqlQueryIsMutation(query)
}

/** `gh api` sends a POST when it gets a body without an explicit method. Fields of a readable GraphQL query are still safe. */
function apiCallIsImplicitWrite(args: string[], parts: readonly GhCallPart[]): boolean {
  if (parts.some((part) => part.kind === 'method')) {
    return false
  }
  if (parts.some((part) => part.kind === 'input')) {
    return true
  }
  if (!parts.some((part) => part.kind === 'field')) {
    return false
  }
  const isGraphQl = findGhApiEndpoint(args)?.replace(/^\//, '') === 'graphql'
  return !(isGraphQl && parts.some((part) => graphQlQueryOf(part) !== null))
}

/** Whether a `gh` or `glab` call looks safe to repeat after an uncertain response. */
export function argsLookIdempotent(args: string[]): boolean {
  const isApi = args[0] === 'api'
  const parts = readGhCall(args, isApi)
  if (parts.some(partBlocksRetry)) {
    return false
  }
  return isApi ? !apiCallIsImplicitWrite(args, parts) : !NON_IDEMPOTENT_GH_VERBS.has(args[1])
}
