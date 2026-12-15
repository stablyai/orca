import { findGhApiEndpoint } from './gh-rate-limit-breaker'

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

const GRAPHQL_MUTATION_KEYWORD = /(?:^|[\s}])mutation(?:\s|\(|{|$)/

function stripGraphQlComments(query: string): string {
  return query.replace(/#[^\r\n]*/g, '')
}

function extractAttachedApiFieldValue(arg: string): { value: string; typed: boolean } | null {
  if (arg.startsWith('--raw-field=')) {
    return { value: arg.slice('--raw-field='.length), typed: false }
  }
  if (arg.startsWith('--field=')) {
    return { value: arg.slice('--field='.length), typed: true }
  }
  if (arg.startsWith('-f') && arg.length > 2) {
    return { value: arg.startsWith('-f=') ? arg.slice(3) : arg.slice(2), typed: false }
  }
  if (arg.startsWith('-F') && arg.length > 2) {
    return { value: arg.startsWith('-F=') ? arg.slice(3) : arg.slice(2), typed: true }
  }
  return null
}

export function argsLookIdempotent(args: string[]): boolean {
  let explicitMethodSeen = false
  let hasApiBodyField = false
  let hasInputBody = false
  let hasGraphQlQuery = false
  const apiEndpoint = args[0] === 'api' ? findGhApiEndpoint(args) : null
  const isGraphQlApi = apiEndpoint?.replace(/^\//, '') === 'graphql'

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
    const operation = stripGraphQlComments(rawQuery).toLowerCase()
    return !GRAPHQL_MUTATION_KEYWORD.test(operation)
  }

  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '-X' || a === '--method') {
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
    if (a.startsWith('-X') && a.length > 2) {
      explicitMethodSeen = true
      const value = a.startsWith('-X=') ? a.slice(3) : a.slice(2)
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
    if (a === '-f' || a === '-F' || a === '--field' || a === '--raw-field') {
      hasApiBodyField = true
      const next = args[i + 1]
      if (typeof next === 'string') {
        if (!inspectFieldValue(next, a === '-F' || a === '--field')) {
          return false
        }
        i++
      }
      continue
    }
    const attached = extractAttachedApiFieldValue(a)
    if (attached) {
      hasApiBodyField = true
      if (!inspectFieldValue(attached.value, attached.typed)) {
        return false
      }
      continue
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
  if (args.length >= 2 && args[0] !== 'api') {
    if (NON_IDEMPOTENT_GH_VERBS.has(args[1])) {
      return false
    }
  }
  return true
}
