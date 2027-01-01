import { existsSync, globSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir, hostname, userInfo } from 'node:os'
import { posix, win32 } from 'node:path'
import { compareCodePoints } from '#shared/sidebar-list/sorting/text-order'
import { parseSshConfigDirective, splitOpenSshArguments } from './ssh-config-arguments'

type PathApi = typeof posix | typeof win32

type IncludeExpansionContext = {
  cache: Map<string, string>
  expandedChars: number
  expansions: number
  home: string
  pathApi: PathApi
  rootDir: string
  shortHostname: string
  uid?: string
  username: string
  warnedLimit: boolean
}

const MAX_INCLUDE_GLOB_MATCHES = 256
const MAX_INCLUDE_FILE_BYTES = 1024 * 1024
// Matches OpenSSH readconf.c's nesting limit and caps non-cyclic DAG expansion.
const MAX_INCLUDE_DEPTH = 16
const MAX_INCLUDE_EXPANSIONS = 1024
const MAX_EXPANDED_CHARS = 4 * 1024 * 1024
const TARGET_DEPENDENT_INCLUDE_TOKENS = new Set(['h', 'n', 'p', 'r', 'j', 'k', 'C'])

export function expandSshConfigIncludes(configPath: string): string {
  const home = homedir()
  const pathApi = getPathApi(configPath)
  const currentUser = getCurrentUser()
  const localHostname = hostname()

  const context: IncludeExpansionContext = {
    cache: new Map(),
    expandedChars: 0,
    expansions: 0,
    home,
    pathApi,
    rootDir: pathApi.dirname(configPath),
    shortHostname: localHostname.split('.')[0] || localHostname,
    uid: getCurrentUid(),
    username: currentUser,
    warnedLimit: false
  }

  return expandSshConfigFile(configPath, context, []).join('\n')
}

function warnExpansionLimit(context: IncludeExpansionContext, reason: string): void {
  if (context.warnedLimit) {
    return
  }
  context.warnedLimit = true
  console.warn(`[ssh] Stopping SSH config include expansion: ${reason}`)
}

function pushExpandedLine(
  target: string[],
  line: string,
  context: IncludeExpansionContext
): boolean {
  const nextChars = context.expandedChars + line.length + 1
  if (nextChars > MAX_EXPANDED_CHARS) {
    warnExpansionLimit(context, `expanded config exceeds ${MAX_EXPANDED_CHARS} characters`)
    return false
  }
  context.expandedChars = nextChars
  target.push(line)
  return true
}

function expandSshConfigFile(
  filePath: string,
  context: IncludeExpansionContext,
  activeStack: string[],
  enclosingBlock = 'Host *',
  isCanonical = false
): string[] {
  if (activeStack.length > MAX_INCLUDE_DEPTH) {
    warnExpansionLimit(context, `include depth exceeds ${MAX_INCLUDE_DEPTH}`)
    return []
  }
  if (activeStack.length > 0) {
    if (context.expansions >= MAX_INCLUDE_EXPANSIONS) {
      warnExpansionLimit(context, `include count exceeds ${MAX_INCLUDE_EXPANSIONS}`)
      return []
    }
    context.expansions += 1
  }
  const canonicalPath = isCanonical ? filePath : getCanonicalPath(filePath)
  if (!canonicalPath || activeStack.includes(canonicalPath)) {
    return []
  }

  const rawContent = readCachedFile(canonicalPath, context)
  if (rawContent === null) {
    return []
  }

  const expandedLines: string[] = []
  const nextStack = [...activeStack, canonicalPath]
  let currentBlock = enclosingBlock

  for (const line of rawContent.split(/\r?\n/)) {
    const directive = parseSshConfigDirective(line)
    if (directive?.key !== 'include') {
      if (directive?.key === 'host' || directive?.key === 'match') {
        currentBlock = line
      }
      if (!pushExpandedLine(expandedLines, line, context)) {
        break
      }
      continue
    }

    // Why: OpenSSH reads every included file, and the lines after the Include, in the enclosing
    // Host/Match block (readconf.c restores activep), so no file's options may attach to the
    // last Host of the file before it.
    let limitHit = false
    for (const includeArg of splitOpenSshArguments(directive.rawValue)) {
      const paths = resolveIncludePaths(includeArg, context)
      const isGlob = Array.isArray(paths)
      for (const path of isGlob ? paths : [paths]) {
        if (context.expansions >= MAX_INCLUDE_EXPANSIONS) {
          warnExpansionLimit(context, `include count exceeds ${MAX_INCLUDE_EXPANSIONS}`)
          limitHit = true
          break
        }
        const includedLines = expandSshConfigFile(path, context, nextStack, currentBlock, isGlob)
        if (includedLines.length > 0) {
          appendExpandedLines(expandedLines, includedLines)
          if (!pushExpandedLine(expandedLines, currentBlock, context)) {
            limitHit = true
            break
          }
        }
        if (context.expandedChars >= MAX_EXPANDED_CHARS) {
          limitHit = true
          break
        }
      }
      if (limitHit) {
        break
      }
    }
    if (limitHit) {
      break
    }
  }

  return expandedLines
}

function appendExpandedLines(target: string[], lines: readonly string[]): void {
  // Avoid spreading user-controlled Include lines; large files can exceed JavaScript argument limits.
  for (const line of lines) {
    target.push(line)
  }
}

function readCachedFile(filePath: string, context: IncludeExpansionContext): string | null {
  const cached = context.cache.get(filePath)
  if (cached !== undefined) {
    return cached
  }

  try {
    const stats = statSync(filePath)
    if (!stats.isFile()) {
      console.warn(`[ssh] Skipping SSH config include "${filePath}": not a regular file`)
      return null
    }
    if (stats.size > MAX_INCLUDE_FILE_BYTES) {
      console.warn(
        `[ssh] Skipping SSH config include "${filePath}": size ${stats.size} exceeds ${MAX_INCLUDE_FILE_BYTES} bytes`
      )
      return null
    }
    const content = readFileSync(filePath, 'utf-8')
    context.cache.set(filePath, content)
    return content
  } catch {
    return null
  }
}

// A literal still needs resolution. Glob matches are already canonical from deduplication.
function resolveIncludePaths(pattern: string, context: IncludeExpansionContext): string | string[] {
  const withEnv = expandEnvironmentVariables(pattern)
  if (withEnv === null) {
    return []
  }

  const withTokens = expandIncludeTokens(withEnv, context)
  if (withTokens === null) {
    return []
  }

  const { pathApi } = context
  const absolutePattern = resolveIncludePatternPath(withTokens, context)
  if (hasGlobPattern(absolutePattern)) {
    try {
      const { cwd: start, levels } = toOpenSshGlob(absolutePattern, pathApi)
      const followSymlinks = levels.length > 1
      let matches = [start]
      for (const [depth, level] of levels.entries()) {
        const isLast = depth === levels.length - 1
        const end = isLast ? '' : pathApi.sep
        const found = matches
          .flatMap((cwd) =>
            globSync(level, { cwd, followSymlinks }).map((match) => pathApi.resolve(cwd, match))
          )
          // OpenSSH glob(3) orders matches bytewise, not by locale collation.
          .sort((a, b) => compareCodePoints(a + end, b + end))
        // Later repeats through a link change no host, so they must not multiply work or fill the cap.
        const seen = new Set<string>()
        matches = []
        for (const path of found) {
          const canonicalPath = getCanonicalPath(path)
          const key = canonicalPath ?? path
          if (seen.has(key)) {
            continue
          }
          if (isLast && seen.size === MAX_INCLUDE_GLOB_MATCHES) {
            console.warn(
              `[ssh] Include pattern "${absolutePattern}" matched ${found.length} files; processing first ${MAX_INCLUDE_GLOB_MATCHES}`
            )
            break
          }
          seen.add(key)
          const match = isLast ? canonicalPath : path
          if (match !== null) {
            matches.push(match)
          }
        }
      }
      return matches
    } catch {
      return []
    }
  }

  return existsSync(absolutePattern) ? absolutePattern : []
}

function expandEnvironmentVariables(input: string): string | null {
  let missing = false
  const expanded = input.replaceAll(/\$\{([^}]+)\}/g, (_, name: string) => {
    const value = process.env[name]
    if (value === undefined) {
      missing = true
      return ''
    }
    return value
  })

  return missing ? null : expanded
}

function expandIncludeTokens(input: string, context: IncludeExpansionContext): string | null {
  let output = ''

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i]
    if (char !== '%') {
      output += char
      continue
    }

    const token = input[i + 1]
    if (!token) {
      output += char
      continue
    }

    if (token === '%') {
      output += '%'
      i += 1
      continue
    }

    if (TARGET_DEPENDENT_INCLUDE_TOKENS.has(token)) {
      return null
    }

    if (token === 'd') {
      output += context.home
      i += 1
      continue
    }

    if (token === 'u') {
      output += context.username
      i += 1
      continue
    }

    if (token === 'i') {
      if (!context.uid) {
        return null
      }
      output += context.uid
      i += 1
      continue
    }

    if (token === 'l') {
      output += hostname()
      i += 1
      continue
    }

    if (token === 'L') {
      output += context.shortHostname
      i += 1
      continue
    }

    output += `%${token}`
    i += 1
  }

  return output
}

function resolveIncludePatternPath(input: string, context: IncludeExpansionContext): string {
  const pathApi = context.pathApi
  if (input === '~') {
    return context.home
  }
  if (input.startsWith('~/') || input.startsWith('~\\')) {
    return pathApi.join(context.home, input.slice(2))
  }

  if (pathApi.isAbsolute(input)) {
    return pathApi.normalize(input)
  }

  return pathApi.normalize(pathApi.join(context.rootDir, input))
}

// OpenSSH's glob(3) reads a ** segment as *; Node's walks the whole tree on the main thread.
function toOpenSshGlob(
  pattern: string,
  { parse, sep }: PathApi
): { cwd: string; levels: string[] } {
  const { root } = parse(pattern)
  const segments = pattern.slice(root.length).split(sep)
  // Node expands braces and reads escapes as separators, so rewriting those could match elsewhere.
  if (!segments.includes('**') || segments.some((segment) => /[{\\]/.test(segment))) {
    return { cwd: root, levels: [pattern] }
  }
  // ssh enters linked folders; Node skips links to an ancestor, so match one level at a time.
  const firstGlob = segments.findIndex(hasGlobPattern)
  const levels = segments.slice(firstGlob).map((segment) => (segment === '**' ? '*' : segment))
  return {
    cwd: root + segments.slice(0, firstGlob).join(sep),
    // The trailing dot keeps only folders and links to folders.
    levels: levels.map((level, i) => (i < levels.length - 1 ? `${level}/.` : level))
  }
}

function hasGlobPattern(input: string): boolean {
  return /[*?[]/.test(input)
}

function getCanonicalPath(filePath: string): string | null {
  try {
    return realpathSync.native(filePath)
  } catch {
    return null
  }
}

function getCurrentUid(): string | undefined {
  try {
    const info = userInfo()
    if (typeof info.uid === 'number' && info.uid >= 0) {
      return String(info.uid)
    }
  } catch {
    return undefined
  }

  if (typeof process.getuid === 'function') {
    try {
      return String(process.getuid())
    } catch {
      return undefined
    }
  }

  return undefined
}

function getCurrentUser(): string {
  try {
    const info = userInfo()
    if (info.username) {
      return info.username
    }
  } catch {
    // Fall back to environment variables below.
  }

  return process.env.USER ?? process.env.USERNAME ?? ''
}

function getPathApi(filePath: string): PathApi {
  return /^[a-zA-Z]:[\\/]/.test(filePath) || filePath.startsWith('\\\\') ? win32 : posix
}
