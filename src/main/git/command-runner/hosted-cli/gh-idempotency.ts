import {
  findGhApiEndpoint,
  GH_API_VALUE_FLAGS,
  normalizeGhApiEndpointPath,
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

function extractLongApiFieldValue(arg: string): { value: string; typed: boolean } | null {
  if (arg.startsWith('--raw-field=')) {
    return { value: arg.slice('--raw-field='.length), typed: false }
  }
  if (arg.startsWith('--field=')) {
    return { value: arg.slice('--field='.length), typed: true }
  }
  return null
}

export function argsLookIdempotent(args: string[]): boolean {
  let explicitMethodSeen = false
  let hasApiBodyField = false
  let hasInputBody = false
  let hasGraphQlQuery = false
  const apiEndpoint = args[0] === 'api' ? findGhApiEndpoint(args) : null
  const isGraphQlApi =
    apiEndpoint !== null && normalizeGhApiEndpointPath(apiEndpoint).split('?')[0] === 'graphql'

  const inspectFieldValue = (value: string, typed: boolean): boolean => {
    if (!value.startsWith('query=')) {
      return true
    }
    const rawQuery = value.slice('query='.length)
    // Stdin/file GraphQL queries cannot be inspected statically; require explicit `idempotent: true`.
    if (typed && rawQuery.startsWith('@')) {
      return false
    }
    hasGraphQlQuery = true
    return !graphqlQueryIsMutation(rawQuery)
  }

  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') {
      break
    }
    if (a === '--method' || (args[0] !== 'api' && a === '-X')) {
      explicitMethodSeen = true
      const next = args[i + 1]
      if (typeof next === 'string' && NON_IDEMPOTENT_METHODS.has(next.toUpperCase())) {
        return false
      }
      i++
      continue
    }
    if (a.startsWith('--method=')) {
      explicitMethodSeen = true
      const value = a.slice('--method='.length)
      if (NON_IDEMPOTENT_METHODS.has(value.toUpperCase())) {
        return false
      }
      continue
    }
    if (a === '--input' || a.startsWith('--input=')) {
      hasInputBody = true
      if (a === '--input') {
        i++
      }
      continue
    }
    // `gh api` auto-POSTs when -f/-F/--field body fields are given without -X; track them.
    if (a === '--field' || a === '--raw-field') {
      hasApiBodyField = true
      const next = args[i + 1]
      if (typeof next === 'string') {
        if (!inspectFieldValue(next, a === '--field')) {
          return false
        }
        i++
      }
      continue
    }
    const longField = extractLongApiFieldValue(a)
    if (longField) {
      hasApiBodyField = true
      if (!inspectFieldValue(longField.value, longField.typed)) {
        return false
      }
      continue
    }
    if (args[0] === 'api') {
      const shortFlag = parseGhApiShortValueFlag(a)
      if (shortFlag) {
        const value = shortFlag.inlineValue !== undefined ? shortFlag.inlineValue : args[i + 1]
        if (shortFlag.inlineValue === undefined) {
          i++
        }
        if (shortFlag.flag === 'X') {
          explicitMethodSeen = true
          if (typeof value === 'string' && NON_IDEMPOTENT_METHODS.has(value.toUpperCase())) {
            return false
          }
        } else if (shortFlag.flag === 'f' || shortFlag.flag === 'F') {
          hasApiBodyField = true
          if (typeof value === 'string' && !inspectFieldValue(value, shortFlag.flag === 'F')) {
            return false
          }
        }
        continue
      }
      // Skip values of other long value-taking `gh api` flags (e.g. `--jq -Xfoo`).
      if (GH_API_VALUE_FLAGS.has(a)) {
        i++
        continue
      }
    }
    // GraphQL mutations must not be retried after an uncertain response.
    if (a.startsWith('query=') && !inspectFieldValue(a, false)) {
      return false
    }
  }
  // Body fields imply POST unless a method is explicit; GraphQL queries remain safe to retry unless --input is used.
  if (
    args[0] === 'api' &&
    !explicitMethodSeen &&
    (hasInputBody || (hasApiBodyField && !(isGraphQlApi && hasGraphQlQuery)))
  ) {
    return false
  }
  if (args.length >= 2 && args[0] !== 'api' && NON_IDEMPOTENT_GH_VERBS.has(args[1])) {
    return false
  }
  return true
}
