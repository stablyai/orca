import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { createTimedLruCache } from './definition-candidate-ranking'
import { joinWorktreePath, normalizePosixUnderRoot } from './import-candidate-paths'
import type { LanguageImportMatch } from './language-import-resolvers'
import { errorMessage } from '#shared/errors/error-message'

type ComposerPsr4Rule = {
  namespacePrefix: string
  directories: readonly string[]
}

const MAX_COMPOSER_BYTES = 256 * 1024
const MAX_PSR4_RULES = 128
const MAX_PSR4_DIRS_PER_RULE = 8
const MAX_PHP_CANDIDATES = 32

const composerCache = createTimedLruCache<readonly ComposerPsr4Rule[]>(32, 30_000)
const composerInFlight = new Map<string, Promise<readonly ComposerPsr4Rule[]>>()

export function clearComposerPsr4Cache(): void {
  composerCache.clear()
  composerInFlight.clear()
}

/** Parses `autoload["psr-4"]` and `autoload-dev["psr-4"]` rules from `composer.json`. */
export function parseComposerPsr4Json(jsonText: string): readonly ComposerPsr4Rule[] {
  const errors: ParseError[] = []
  const raw: unknown = parseJsonc(withoutByteOrderMark(jsonText), errors, {
    allowTrailingComma: true
  })
  if (errors.length > 0 || typeof raw !== 'object' || raw === null) {
    return []
  }
  const rules: ComposerPsr4Rule[] = []
  for (const sectionName of ['autoload', 'autoload-dev']) {
    const section: unknown = Reflect.get(raw, sectionName)
    if (typeof section !== 'object' || section === null) {
      continue
    }
    const psr4: unknown = Reflect.get(section, 'psr-4')
    if (typeof psr4 !== 'object' || psr4 === null) {
      continue
    }
    for (const [ns, rawDirs] of Object.entries(psr4)) {
      if (rules.length >= MAX_PSR4_RULES) {
        break
      }
      const list = Array.isArray(rawDirs) ? rawDirs : typeof rawDirs === 'string' ? [rawDirs] : []
      const dirs = list
        .filter((d): d is string => typeof d === 'string')
        .slice(0, MAX_PSR4_DIRS_PER_RULE)
        .map((d) => (d.trim() === '' ? '' : normalizePosixUnderRoot(d, { allowRoot: true })))
        .filter((d): d is string => d !== null)
      if (dirs.length > 0) {
        const normalizedNs = ns.replace(/^\\+/, '').replace(/\\*$/, '\\')
        rules.push({
          namespacePrefix: normalizedNs === '\\' ? '' : normalizedNs,
          directories: dirs
        })
      }
    }
  }
  rules.sort((a, b) => b.namespacePrefix.length - a.namespacePrefix.length)
  return rules
}

/** Loads & caches `composer.json` PSR-4 mappings per worktree and host scope. */
async function loadWorktreeComposerPsr4(
  worktreePath: string,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  cacheScopeKey = 'local'
): Promise<readonly ComposerPsr4Rule[]> {
  const key = `${cacheScopeKey}\0${worktreePath}`
  const cached = composerCache.get(key)
  if (cached) {
    return cached
  }
  const inFlight = composerInFlight.get(key)
  if (inFlight) {
    return inFlight
  }
  const promise = (async () => {
    try {
      const data = await readFile(joinWorktreePath(worktreePath, 'composer.json'))
      const rules =
        data && !data.isBinary && data.content.length <= MAX_COMPOSER_BYTES
          ? parseComposerPsr4Json(data.content)
          : []
      composerCache.set(key, rules)
      return rules
    } catch (error) {
      // Negative-cache ENOENT so repos without composer.json do not hit disk/RPC on every hover.
      const msg = errorMessage(error)
      if (/ENOENT|no such file|not found/i.test(msg)) {
        composerCache.set(key, [])
      }
      return []
    } finally {
      composerInFlight.delete(key)
    }
  })()
  composerInFlight.set(key, promise)
  return promise
}

/** Maps a PHP FQCN (`App\Services\InvoiceService`) to bounded candidate `.php` paths via PSR-4 rules. */
function buildPhpPsr4Candidates(fqcn: string, rules: readonly ComposerPsr4Rule[]): string[] {
  const cleanFqcn = fqcn.replace(/^\\+/, '')
  if (!cleanFqcn || cleanFqcn.includes('\0')) {
    return []
  }
  const results: string[] = []
  const seen = new Set<string>()
  for (const rule of rules) {
    if (rule.namespacePrefix && !cleanFqcn.startsWith(rule.namespacePrefix)) {
      continue
    }
    const remainder = cleanFqcn.slice(rule.namespacePrefix.length).replace(/\\/g, '/')
    if (!remainder) {
      continue
    }
    for (const dir of rule.directories) {
      const joined = dir ? `${dir}/${remainder}.php` : `${remainder}.php`
      const normalized = normalizePosixUnderRoot(joined)
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized)
        results.push(normalized)
        if (results.length >= MAX_PHP_CANDIDATES) {
          return results
        }
      }
    }
  }
  return results
}

// PHP keywords (`use`, `function`, `const`, `as`, `require`, `include`, `__DIR__`) are case-insensitive.
const PHP_GROUP_USE_PATTERN =
  /^[^\S\r\n]*use\s+(?:(?:function|const)\s+)?\\?([A-Za-z_]\w*(?:\\[A-Za-z_]\w*)*)\\\{([^};]{0,1024})\}\s*;/gim
const PHP_USE_STMT_PATTERN = /^[^\S\r\n]*use\s+(?:(?:function|const)\s+)?([^;{}\r\n]{1,1024});/gim
const PHP_REQUIRE_PATTERN =
  /\b(?:require|include)(?:_once)?\s*(?:\(\s*)?(__DIR__\s*\.\s*)?['"]([^'"\n]{1,512})['"]/gi

/** Blanks PHP line and block comments while keeping quoted strings so require paths survive. */
function stripPhpComments(sourceText: string): string {
  const kept: string[] = []
  let from = 0
  let i = 0
  while (i < sourceText.length) {
    const ch = sourceText[i]
    const next = sourceText[i + 1]
    if (ch === "'" || ch === '"') {
      i += 1
      while (i < sourceText.length && sourceText[i] !== ch && sourceText[i] !== '\n') {
        i += sourceText[i] === '\\' ? 2 : 1
      }
      if (sourceText[i] === ch) {
        i += 1
      }
      continue
    }
    const lineComment = (ch === '/' && next === '/') || (ch === '#' && next !== '[')
    const blockComment = ch === '/' && next === '*'
    if (!lineComment && !blockComment) {
      i += 1
      continue
    }
    kept.push(sourceText.slice(from, i), ' ')
    if (blockComment) {
      const end = sourceText.indexOf('*/', i + 2)
      i = end === -1 ? sourceText.length : end + 2
    } else {
      const end = sourceText.indexOf('\n', i + 2)
      i = end === -1 ? sourceText.length : end
    }
    from = i
  }
  kept.push(sourceText.slice(from))
  return kept.join('')
}

/** Resolves PHP `use Namespace\Class;`, PHP 7+ group `use App\{Foo, Bar};`, and `require_once` files.
 * `importText` holds the real `use` statements from the syntax tree (raw source when unparsed). */
export async function findPhpLocalSymbolImport(
  worktreePath: string,
  currentRelativePath: string,
  sourceText: string,
  importText: string,
  symbolName: string,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  cacheScopeKey = 'local'
): Promise<LanguageImportMatch | null> {
  const matchFqcn = async (
    fqcn: string,
    shortName: string
  ): Promise<LanguageImportMatch | null> => {
    const rules = await loadWorktreeComposerPsr4(worktreePath, readFile, cacheScopeKey)
    const candidates = buildPhpPsr4Candidates(fqcn, rules)
    return candidates.length > 0 ? { candidates, importedName: shortName } : null
  }

  const cleanImportText = stripPhpComments(importText)
  for (const match of cleanImportText.matchAll(PHP_GROUP_USE_PATTERN)) {
    const prefix = match[1]
    for (const rawItem of match[2].split(',')) {
      const item = rawItem.trim()
      const aliasParts = /^([A-Za-z_]\w*(?:\\[A-Za-z_]\w*)*)(?:\s+as\s+([A-Za-z_]\w*))?$/i.exec(
        item
      )
      if (!aliasParts) {
        continue
      }
      const shortName = aliasParts[1].split('\\').at(-1)
      if ((aliasParts[2] ?? shortName) === symbolName && shortName) {
        const hit = await matchFqcn(`${prefix}\\${aliasParts[1]}`, shortName)
        if (hit) {
          return hit
        }
      }
    }
  }

  for (const match of cleanImportText.matchAll(PHP_USE_STMT_PATTERN)) {
    for (const rawItem of match[1].split(',')) {
      const item = rawItem.trim().replace(/^\\+/, '')
      const aliasParts = /^([A-Za-z_]\w*(?:\\[A-Za-z_]\w*)+)(?:\s+as\s+([A-Za-z_]\w*))?$/i.exec(
        item
      )
      if (!aliasParts) {
        continue
      }
      const shortName = aliasParts[1].split('\\').at(-1)
      if ((aliasParts[2] ?? shortName) === symbolName && shortName) {
        const hit = await matchFqcn(aliasParts[1], shortName)
        if (hit) {
          return hit
        }
      }
    }
  }

  const curDir = currentRelativePath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .slice(0, -1)
    .join('/')
  const requireCandidates: string[] = []
  const seen = new Set<string>()
  for (const match of stripPhpComments(sourceText).matchAll(PHP_REQUIRE_PATTERN)) {
    const hasDirPrefix = Boolean(match[1])
    const rawRel = match[2].replace(/\\/g, '/')
    if (!hasDirPrefix && rawRel.startsWith('/')) {
      continue
    }
    const stripped = hasDirPrefix && rawRel.startsWith('/') ? rawRel.slice(1) : rawRel
    const norm = normalizePosixUnderRoot(curDir ? `${curDir}/${stripped}` : stripped)
    if (norm && norm.endsWith('.php') && !seen.has(norm)) {
      seen.add(norm)
      requireCandidates.push(norm)
      if (requireCandidates.length >= MAX_PHP_CANDIDATES) {
        break
      }
    }
  }
  return requireCandidates.length > 0
    ? { candidates: requireCandidates, importedName: symbolName, searchAllExisting: true }
    : null
}
