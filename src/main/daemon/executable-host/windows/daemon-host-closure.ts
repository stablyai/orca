import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileStatSignature } from '../../../filesystem/file-stat-signature'

// Match config/scripts/macos/terminal-host-bundle/macos-terminal-host-bundle.cjs so Windows
// relocation walks the exact same relative module closure as the macOS terminal host.
const LOAD_CALL = /\b(?:require|import)\(/g
const LITERAL_ARGUMENT = /^\s*([`'"])([^`'"$]+)\1\s*\)/

type CachedRelativeSpecifiers = {
  signature: string
  specifiers: readonly string[]
}

const MAX_PARSED_SPECIFIER_CACHE_ENTRIES = 64
const parsedSpecifierCache = new Map<string, CachedRelativeSpecifiers>()

/** Test-only observer to assert ephemeral staging walks do not retain cache entries. */
export function getDaemonClosureCacheSizeForTests(): number {
  return parsedSpecifierCache.size
}

function isWithinDir(rootDir: string, candidatePath: string): boolean {
  const rel = relative(rootDir, candidatePath)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function detachString(value: string): string {
  // Detach V8 sliced strings so cached relative specifiers never retain the parent JS file buffer.
  return Buffer.from(value, 'utf8').toString('utf8')
}

function parseRelativeSpecifiers(file: string, source: string): string[] {
  const specifiers: string[] = []
  for (const call of source.matchAll(LOAD_CALL)) {
    const literal = LITERAL_ARGUMENT.exec(source.slice(call.index + call[0].length))
    if (!literal) {
      throw new Error(`daemon-host relocation: ${file} loads a module by a computed name`)
    }
    const specifier = literal[2]!
    if (specifier.startsWith('.')) {
      specifiers.push(detachString(specifier))
    }
  }
  return specifiers
}

function rememberParsedSpecifiers(file: string, entry: CachedRelativeSpecifiers): void {
  parsedSpecifierCache.delete(file)
  while (parsedSpecifierCache.size >= MAX_PARSED_SPECIFIER_CACHE_ENTRIES) {
    const oldest = parsedSpecifierCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    parsedSpecifierCache.delete(oldest)
  }
  parsedSpecifierCache.set(file, entry)
}

async function readRelativeSpecifiersAsync(
  file: string,
  useCache: boolean
): Promise<readonly string[]> {
  if (!useCache) {
    return parseRelativeSpecifiers(file, await readFile(file, 'utf8'))
  }
  const signature = fileStatSignature(await stat(file, { bigint: true }))
  const cached = parsedSpecifierCache.get(file)
  if (cached && cached.signature === signature) {
    return cached.specifiers
  }
  const source = await readFile(file, 'utf8')
  const specifiers = parseRelativeSpecifiers(file, source)
  rememberParsedSpecifiers(file, { signature, specifiers })
  return specifiers
}

async function resolveRelativeTargetAsync(
  fromFile: string,
  specifier: string,
  outMainDir: string
): Promise<string | null> {
  const base = resolve(dirname(fromFile), specifier)
  for (const candidate of [base, `${base}.js`, join(base, 'index.js')]) {
    try {
      const info = await stat(candidate)
      if (info.isFile()) {
        if (!isWithinDir(outMainDir, candidate)) {
          throw new Error(
            `daemon-host relocation: ${fromFile} loads ${specifier} outside ${outMainDir}`
          )
        }
        return candidate.endsWith('.js') ? candidate : null
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('daemon-host relocation:')) {
        throw error
      }
    }
  }
  throw new Error(`daemon-host relocation: ${fromFile} loads ${specifier}, which does not exist`)
}

/**
 * Walks static and dynamic relative require()/import() calls starting from `daemon-entry.js`
 * and returns the sorted list of additional reachable `.js` files inside the same `out/main`
 * directory. Rejects on missing targets, path escapes, or non-literal loads so relocation
 * fails closed rather than publishing an incomplete daemon host.
 */
export async function resolveDaemonEntryClosureAsync(
  entrySourcePath: string,
  options: { cache?: boolean } = {}
): Promise<string[]> {
  const useCache = options.cache !== false
  const resolvedEntry = resolve(entrySourcePath)
  const outMainDir = dirname(resolvedEntry)
  const visited = new Set<string>()
  const pending = [resolvedEntry]

  while (pending.length > 0) {
    const file = pending.pop()!
    if (visited.has(file)) {
      continue
    }
    visited.add(file)
    const specifiers = await readRelativeSpecifiersAsync(file, useCache)
    for (const specifier of specifiers) {
      const target = await resolveRelativeTargetAsync(file, specifier, outMainDir)
      if (target && !visited.has(target)) {
        pending.push(target)
      }
    }
  }

  visited.delete(resolvedEntry)
  return [...visited].sort((left, right) => left.localeCompare(right, 'en'))
}
