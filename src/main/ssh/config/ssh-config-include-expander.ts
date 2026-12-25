import { existsSync, globSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir, hostname, userInfo } from 'node:os'
import { posix, win32 } from 'node:path'
import { compareCodePoints } from '../../../shared/sidebar-list/sorting/text-order'
import { parseSshConfigDirective, splitOpenSshArguments } from './ssh-config-arguments'

type PathApi = typeof posix | typeof win32

type IncludeExpansionContext = {
  canonicalPaths: Map<string, string | null>
  cache: Map<string, string>
  home: string
  pathApi: PathApi
  rootDir: string
  shortHostname: string
  uid?: string
  username: string
}

const MAX_INCLUDE_GLOB_MATCHES = 256
const MAX_INCLUDE_FILE_BYTES = 1024 * 1024
const TARGET_DEPENDENT_INCLUDE_TOKENS = new Set(['h', 'n', 'p', 'r', 'j', 'k', 'C'])

export function expandSshConfigIncludes(configPath: string): string {
  const home = homedir()
  const pathApi = getPathApi(configPath)
  const currentUser = getCurrentUser()
  const localHostname = hostname()

  const context: IncludeExpansionContext = {
    canonicalPaths: new Map(),
    cache: new Map(),
    home,
    pathApi,
    rootDir: pathApi.dirname(configPath),
    shortHostname: localHostname.split('.')[0] || localHostname,
    uid: getCurrentUid(),
    username: currentUser
  }

  return expandSshConfigFile(configPath, context, []).join('\n')
}

function expandSshConfigFile(
  filePath: string,
  context: IncludeExpansionContext,
  activeStack: string[],
  enclosingBlock = 'Host *'
): string[] {
  const canonicalPath = getCanonicalPath(filePath, context)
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
      expandedLines.push(line)
      continue
    }

    // Why: OpenSSH reads every included file, and the lines after the Include, in the enclosing
    // Host/Match block (readconf.c restores activep), so no file's options may attach to the
    // last Host of the file before it.
    for (const includeArg of splitOpenSshArguments(directive.rawValue)) {
      for (const matchedPath of resolveIncludePaths(includeArg, context)) {
        const includedLines = expandSshConfigFile(matchedPath, context, nextStack, currentBlock)
        if (includedLines.length > 0) {
          appendExpandedLines(expandedLines, includedLines)
          expandedLines.push(currentBlock)
        }
      }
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

function resolveIncludePaths(pattern: string, context: IncludeExpansionContext): string[] {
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
        const firstPaths = new Map<string, string>()
        for (const path of found) {
          const realPath = getCanonicalPath(path, context) ?? path
          if (firstPaths.has(realPath)) {
            continue
          }
          if (isLast && firstPaths.size === MAX_INCLUDE_GLOB_MATCHES) {
            console.warn(
              `[ssh] Include pattern "${absolutePattern}" matched ${found.length} files; processing first ${MAX_INCLUDE_GLOB_MATCHES}`
            )
            break
          }
          firstPaths.set(realPath, path)
        }
        matches = [...firstPaths.values()]
      }
      return matches
    } catch {
      return []
    }
  }

  return existsSync(absolutePattern) ? [absolutePattern] : []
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

function getCanonicalPath(filePath: string, context: IncludeExpansionContext): string | null {
  const cached = context.canonicalPaths.get(filePath)
  if (cached !== undefined) {
    return cached
  }
  let resolved: string | null
  try {
    resolved = realpathSync.native(filePath)
  } catch {
    resolved = null
  }
  context.canonicalPaths.set(filePath, resolved)
  return resolved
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
