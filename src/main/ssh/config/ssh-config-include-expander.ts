import { existsSync, globSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir, hostname, userInfo } from 'node:os'
import { posix, win32 } from 'node:path'
import { compareCodePoints } from '../../../shared/sidebar-list/sorting/text-order'
import { parseSshConfigDirective, splitOpenSshArguments } from './ssh-config-arguments'

type PathApi = typeof posix | typeof win32

type IncludeExpansionContext = {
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

/** Include-expanded config lines; `includeScopes[i]` lists the Host/Match lines enclosing each Include on line i's path. */
export type ExpandedSshConfig = {
  lines: string[]
  includeScopes: (readonly string[])[]
  /** Half-open ranges of included lines, excluding the synthetic restore row. */
  includeRanges: [number, number][]
}

export function expandSshConfigIncludes(configPath: string): ExpandedSshConfig {
  const home = homedir()
  const pathApi = getPathApi(configPath)
  const currentUser = getCurrentUser()
  const localHostname = hostname()

  const context: IncludeExpansionContext = {
    cache: new Map(),
    home,
    pathApi,
    rootDir: pathApi.dirname(configPath),
    shortHostname: localHostname.split('.')[0] || localHostname,
    uid: getCurrentUid(),
    username: currentUser
  }

  const expanded: ExpandedSshConfig = { lines: [], includeScopes: [], includeRanges: [] }
  expandSshConfigFile(configPath, context, [], [], expanded)
  return expanded
}

function expandSshConfigFile(
  filePath: string,
  context: IncludeExpansionContext,
  activeStack: string[],
  includeScope: readonly string[],
  output: ExpandedSshConfig
): void {
  const canonicalPath = getCanonicalPath(filePath)
  if (!canonicalPath || activeStack.includes(canonicalPath)) {
    return
  }

  const rawContent = readCachedFile(canonicalPath, context)
  if (rawContent === null) {
    return
  }

  const nextStack = [...activeStack, canonicalPath]
  let currentBlock = includeScope.at(-1) ?? 'Host *'

  for (const line of rawContent.split(/\r?\n/)) {
    const directive = parseSshConfigDirective(line)
    if (directive?.key !== 'include') {
      if (directive?.key === 'host' || directive?.key === 'match') {
        currentBlock = line
      }
      output.lines.push(line)
      output.includeScopes.push(includeScope)
      continue
    }

    // Why: OpenSSH reads every included file, and the lines after the Include, in the enclosing
    // Host/Match block (readconf.c restores activep), so no file's options may attach to the
    // last Host of the file before it. Host blocks inside the file apply only where that
    // enclosing block does (SSHCONF_NEVERMATCH), so the file carries it as its scope.
    const nestedScope = [...includeScope, currentBlock]
    for (const includeArg of splitOpenSshArguments(directive.rawValue)) {
      for (const matchedPath of resolveIncludePaths(includeArg, context)) {
        const lineCount = output.lines.length
        expandSshConfigFile(matchedPath, context, nextStack, nestedScope, output)
        if (output.lines.length > lineCount) {
          output.includeRanges.push([lineCount, output.lines.length])
          output.lines.push(currentBlock)
          output.includeScopes.push(includeScope)
        }
      }
    }
  }
}

function readCachedFile(filePath: string, context: IncludeExpansionContext): string | null {
  const cached = context.cache.get(filePath)
  if (cached !== undefined) {
    return cached
  }

  if (!isReadableRegularFile(filePath)) {
    return null
  }

  try {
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

  const absolutePattern = resolveIncludePatternPath(withTokens, context)
  if (hasGlobPattern(absolutePattern)) {
    try {
      // OpenSSH glob(3) orders matches bytewise, not by locale collation.
      const matches = globSync(absolutePattern).sort(compareCodePoints)
      if (matches.length > MAX_INCLUDE_GLOB_MATCHES) {
        console.warn(
          `[ssh] Include pattern "${absolutePattern}" matched ${matches.length} files; processing first ${MAX_INCLUDE_GLOB_MATCHES}`
        )
        return matches.slice(0, MAX_INCLUDE_GLOB_MATCHES)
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

function isReadableRegularFile(filePath: string): boolean {
  try {
    const stats = statSync(filePath)
    if (!stats.isFile()) {
      console.warn(`[ssh] Skipping SSH config include "${filePath}": not a regular file`)
      return false
    }
    if (stats.size > MAX_INCLUDE_FILE_BYTES) {
      console.warn(
        `[ssh] Skipping SSH config include "${filePath}": size ${stats.size} exceeds ${MAX_INCLUDE_FILE_BYTES} bytes`
      )
      return false
    }
    return true
  } catch {
    return false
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
