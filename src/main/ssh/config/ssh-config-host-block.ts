import { toWildmatchBytes } from '../../project-groups/gitignore-glob'
import { parseSshConfigDirective, splitOpenSshArguments } from './ssh-config-arguments'
import { compileSshHostGlob, matchesSshHostGlobBytes, type SshHostGlob } from './ssh-host-glob'

export type SshConfigHostBlock = {
  rawValue: string
  /** Concrete aliases the block names and does not negate; these become import targets. */
  aliases: string[]
  globs: SshHostGlob[]
  negated: SshHostGlob[]
  /** Matches every alias: a bare `*` pattern and no negation. */
  catchAll: boolean
}

export function parseSshConfigHostBlock(rawValue: string): SshConfigHostBlock {
  const block: SshConfigHostBlock = {
    rawValue,
    aliases: [],
    globs: [],
    negated: [],
    catchAll: false
  }
  for (const pattern of splitOpenSshArguments(rawValue)) {
    if (pattern.startsWith('!')) {
      block.negated.push(compileSshHostGlob(pattern.slice(1)))
    } else if (pattern.includes('*') || pattern.includes('?')) {
      block.catchAll ||= /^\*+$/.test(pattern)
      block.globs.push(compileSshHostGlob(pattern))
    } else {
      block.aliases.push(pattern)
    }
  }
  if (block.negated.length > 0) {
    block.catchAll = false
    // Why: OpenSSH skips the whole block for an alias that matches any negated pattern, case-sensitively.
    block.aliases = block.aliases.filter(
      (alias) => !matchesAny(block.negated, toWildmatchBytes(alias))
    )
  }
  return block
}

function matchesAny(globs: readonly SshHostGlob[], alias: string): boolean {
  for (const glob of globs) {
    if (matchesSshHostGlobBytes(alias, glob)) {
      return true
    }
  }
  return false
}

function globsMatch(block: SshConfigHostBlock, alias: string): boolean {
  return matchesAny(block.globs, alias) && !matchesAny(block.negated, alias)
}

/**
 * Work per alias character to test an alias against these patterns: each test reads the alias about
 * once, and a middle run with `?` is compared at every position.
 */
function globWorkPerCharacter(globs: readonly SshHostGlob[]): number {
  let work = 0
  for (const { segments, hasQuestionMark } of globs) {
    work++
    if (hasQuestionMark) {
      for (let i = 1; i < segments.length - 1; i++) {
        work += segments[i].length
      }
    }
  }
  return work
}

// Config import is synchronous. Keep 20 common patterns over 10k aliases within the budget.
const MAX_GLOB_WORK = 3_000_000

type IncludeScope<T> = {
  candidates: readonly T[]
  unknown: boolean
  matches?: Map<string, readonly T[]>
}
export type HostBlockMatch<T> = { targets: readonly T[]; unknown: boolean }

export function createHostBlockMatcher<T extends { host: string }>(
  hostsByAlias: ReadonlyMap<string, T>,
  hosts: readonly T[]
): {
  match(block: SshConfigHostBlock | null, scopeLines?: readonly string[]): HostBlockMatch<T>
  skippedGlobBlocks(): number
} {
  const multibyte = new Map<string, string>()
  const costs = new WeakMap<readonly T[], number>()
  function aliasWork(targets: readonly T[]): number {
    const prior = costs.get(targets)
    if (prior !== undefined) {
      return prior
    }
    let bytes = 0
    for (const { host } of targets) {
      const text = multibyte.get(host) ?? toWildmatchBytes(host)
      if (text !== host) {
        multibyte.set(host, text)
      }
      // A glob check has a fixed cost even on short aliases.
      bytes += Math.max(12, text.length)
    }
    costs.set(targets, bytes)
    return bytes
  }

  let remaining = MAX_GLOB_WORK
  let skipped = 0
  const all: IncludeScope<T> = { candidates: hosts, unknown: false }
  const scopes = new Map<readonly string[], IncludeScope<T>>()

  function filter(
    scope: IncludeScope<T>,
    block: SshConfigHostBlock,
    named?: ReadonlySet<string>
  ): readonly T[] | null {
    const work =
      aliasWork(scope.candidates) *
      (globWorkPerCharacter(block.globs) + globWorkPerCharacter(block.negated) + (named ? 1 : 0))
    if (work > remaining) {
      remaining = 0
      skipped++
      return null
    }
    remaining -= work
    return scope.candidates.filter(
      ({ host }) => named?.has(host) || globsMatch(block, multibyte.get(host) ?? host)
    )
  }

  // An Include only applies where every enclosing Host matches. Narrow by literal aliases first.
  function resolveInclude(lines: readonly string[]): IncludeScope<T> {
    const blocks = lines.map((line) => {
      const directive = parseSshConfigDirective(line)
      return directive?.key === 'host' ? parseSshConfigHostBlock(directive.rawValue) : null
    })
    const literal = blocks.find((scope) => scope?.globs.length === 0)
    let candidates: readonly T[] = literal
      ? literal.aliases.flatMap((alias) => hostsByAlias.get(alias) ?? [])
      : hosts
    const unknown = blocks.includes(null)
    for (const block of blocks) {
      if (!block || block === literal || block.catchAll) {
        continue
      }
      const narrowed = filter({ candidates, unknown }, block, new Set(block.aliases))
      if (!narrowed) {
        return { candidates, unknown: true }
      }
      candidates = narrowed
    }
    return { candidates, unknown }
  }

  return {
    match(block, scopeLines) {
      let scope = all
      if (scopeLines?.length) {
        scope = scopes.get(scopeLines) ?? resolveInclude(scopeLines)
        scopes.set(scopeLines, scope)
      }
      // A mixed catch-all (Host * db) covers the full scope. The parser applies named values first.
      if (!block || block.catchAll || scope.candidates.length === 0) {
        return { targets: scope.candidates, unknown: !block || scope.unknown }
      }
      // Repeated headers in the same Include scope spend the glob budget only once.
      const cached = scope.matches?.get(block.rawValue)
      if (cached) {
        return { targets: cached, unknown: scope.unknown }
      }
      const matched = filter(scope, block)
      if (!matched) {
        return { targets: scope.candidates, unknown: true }
      }
      scope.matches ??= new Map()
      scope.matches.set(block.rawValue, matched)
      return { targets: matched, unknown: scope.unknown }
    },
    skippedGlobBlocks: () => skipped
  }
}
