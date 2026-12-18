// Resolves the effective working directory of a completed tool call (including explicit cwd/workdir
// fields and directory changes preceding a shell-invoked apply_patch envelope).
import { isAbsolute, resolve, win32 } from 'node:path'

const WINDOWS_PATH = /^[a-zA-Z]:[\\/]|^\\\\/
const COMMAND_PATCH_TOOLS = new Set([
  'exec',
  'shell',
  'local_shell',
  'exec_command',
  'shell_command'
])
const WORKDIR_FIELDS = ['cwd', 'workdir', 'working_directory', 'workingDirectory'] as const
const COMMAND_FIELDS = ['input', 'command', 'cmd', 'patch', 'arguments', 'script'] as const
const PATCH_BEGIN = '*** Begin Patch'
const PATCH_END_LINE = '\n*** End Patch'
const APPLY_COMMAND = /apply_?patch/
const CD_COMMANDS = new Set(['cd', 'pushd', 'chdir', 'set-location', 'sl'])
const CD_FLAGS = new Set(['-L', '-P', '-e', '-n'])
const ENV_ASSIGN = /^[A-Za-z_]\w*=/

export const isWinPathContext = (folder: string): boolean =>
  process.platform === 'win32' || WINDOWS_PATH.test(folder)

export const isAbsoluteForContext = (folder: string, filePath: string): boolean =>
  isWinPathContext(folder) ? win32.isAbsolute(filePath) : isAbsolute(filePath)

const resolveForContext = (folder: string, baseDir: string, filePath: string): string =>
  isWinPathContext(folder) ? win32.resolve(baseDir, filePath) : resolve(baseDir, filePath)

function parseInputRecord(input: unknown): Record<string, unknown> | null {
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
    return input as Record<string, unknown>
  }
  if (typeof input !== 'string' || !input.trimStart().startsWith('{')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(input)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** Splits a shell snippet into simple-command word lists and tracks `(` / `)` subshell tokens. */
function splitShellCommands(snippet: string): {
  commands: string[][]
  unclosedQuotedTail: string | null
} {
  const commands: string[][] = []
  let words: string[] = []
  let word = ''
  let quote: "'" | '"' | null = null
  let quoteStart = -1
  const flushWord = () => {
    if (word !== '') {
      words.push(word)
      word = ''
    }
  }
  const flushCommand = () => {
    flushWord()
    if (words.length > 0) {
      commands.push(words)
      words = []
    }
  }
  for (let i = 0; i < snippet.length; i++) {
    const ch = snippet[i]!
    if (quote) {
      if (quote === '"' && ch === '\\' && i + 1 < snippet.length) {
        word += ch + snippet[++i]!
      } else {
        if (ch === quote) {
          quote = null
        }
        word += ch
      }
      continue
    }
    if (ch === '\\' && i + 1 < snippet.length) {
      word += ch + snippet[++i]!
    } else if (ch === "'" || ch === '"') {
      quote = ch
      quoteStart = i + 1
      word += ch
    } else if (ch === ';' || ch === '\n' || ch === '\r' || ch === '|' || ch === '&') {
      flushCommand()
    } else if (ch === '(' || ch === ')') {
      flushCommand()
      commands.push([ch])
    } else if (/\s/.test(ch)) {
      flushWord()
    } else {
      word += ch
    }
  }
  if (quote !== null) {
    // Discard the unclosed outer wrapper word (e.g. `bash -lc 'cd /other && ...`) and parse its inner body.
    word = ''
    flushCommand()
    return { commands, unclosedQuotedTail: snippet.slice(quoteStart) }
  }
  flushCommand()
  return { commands, unclosedQuotedTail: null }
}

/** Unquotes a static shell path token; returns null for variables, globs, tilde, or `-`. */
function staticShellPath(token: string): string | null {
  if (!token || token === '-') {
    return null
  }
  let out = ''
  let quote: "'" | '"' | null = null
  for (let i = 0; i < token.length; i++) {
    const ch = token[i]!
    if (quote === "'") {
      if (ch === "'") {
        quote = null
      } else {
        out += ch
      }
    } else if (quote === '"') {
      if (ch === '\\' && i + 1 < token.length) {
        const next = token[++i]!
        out += next === '"' || next === '\\' || next === '$' || next === '`' ? next : `\\${next}`
      } else if (ch === '"') {
        quote = null
      } else if (ch === '$' || ch === '`') {
        return null
      } else {
        out += ch
      }
    } else if (ch === "'" || ch === '"') {
      quote = ch
    } else if (ch === '\\' && i + 1 < token.length) {
      out += token[++i]!
    } else if (/[~$`*?[\]{}]/.test(ch)) {
      return null
    } else {
      out += ch
    }
  }
  return quote === null && out !== '' ? out : null
}

function resolveCdTarget(words: readonly string[]): string | null {
  let ignoreOptions = false
  const targets: string[] = []
  for (let i = 1; i < words.length; i++) {
    const arg = words[i]!
    if (!ignoreOptions && arg === '--') {
      ignoreOptions = true
    } else if (!ignoreOptions && CD_FLAGS.has(arg)) {
      continue
    } else if (
      !ignoreOptions &&
      (arg.toLowerCase() === '-path' || arg.toLowerCase() === '-literalpath')
    ) {
      if (i + 1 < words.length) {
        targets.push(words[++i]!)
      }
    } else if (!arg.startsWith('<') && !arg.startsWith('>')) {
      targets.push(arg)
    }
  }
  return targets.length === 1 ? staticShellPath(targets[0]!) : null
}

function advanceEnvDir(folder: string, startDir: string, words: readonly string[]): string | null {
  let current = startDir
  for (let i = 1; i < words.length; i++) {
    const arg = words[i]!
    const raw =
      arg === '-C' || arg === '--chdir'
        ? (words[++i] ?? '')
        : arg.startsWith('--chdir=')
          ? arg.slice('--chdir='.length)
          : null
    if (raw === null) {
      continue
    }
    const target = staticShellPath(raw)
    if (!target) {
      return null
    }
    current = resolveForContext(folder, current, target)
  }
  return current
}

function advanceShellDirectory(
  folder: string,
  startDir: string,
  snippet: string,
  depth = 0
): string | null {
  if (depth > 4) {
    return null
  }
  const { commands, unclosedQuotedTail } = splitShellCommands(snippet)
  let current = startDir
  const subshellStack: string[] = []
  for (const rawWords of commands) {
    const firstIdx = rawWords.findIndex((word) => !ENV_ASSIGN.test(word))
    if (firstIdx === -1) {
      continue
    }
    const words = rawWords.slice(firstIdx)
    const cmd = words[0]!.toLowerCase()
    if (cmd === '(') {
      subshellStack.push(current)
    } else if (cmd === ')') {
      const restored = subshellStack.pop()
      if (restored === undefined) {
        return null
      }
      current = restored
    } else if (cmd === 'popd') {
      return null
    } else if (/^[a-z]:$/i.test(cmd) && isWinPathContext(folder)) {
      current = `${cmd}\\`
    } else if (cmd === 'env') {
      const next = advanceEnvDir(folder, current, words)
      if (!next) {
        return null
      }
      current = next
    } else if (CD_COMMANDS.has(cmd)) {
      const target = resolveCdTarget(words)
      if (!target) {
        return null
      }
      current = resolveForContext(folder, current, target)
    }
  }
  return unclosedQuotedTail !== null
    ? advanceShellDirectory(folder, current, unclosedQuotedTail, depth + 1)
    : current
}

function shellCommandTexts(input: unknown): string[] {
  if (typeof input === 'string') {
    const parsed = parseInputRecord(input)
    return parsed ? shellCommandTexts(parsed) : [input]
  }
  const rec = parseInputRecord(input)
  if (!rec) {
    return []
  }
  return COMMAND_FIELDS.flatMap((key) => {
    const val = rec[key]
    return typeof val === 'string'
      ? [val]
      : Array.isArray(val)
        ? val.filter((entry): entry is string => typeof entry === 'string')
        : []
  })
}

/** Resolves the effective working directory of a tool call; null when a shell directory change cannot be statically resolved. */
export function toolEffectiveBaseDir(
  toolName: string,
  input: unknown,
  folder: string
): string | null {
  const rec = parseInputRecord(input)
  let baseDir = folder
  if (rec) {
    for (const key of WORKDIR_FIELDS) {
      const explicit = rec[key]
      if (typeof explicit === 'string' && explicit.trim() !== '') {
        baseDir = resolveForContext(folder, folder, explicit.trim())
        break
      }
    }
  }
  if (!COMMAND_PATCH_TOOLS.has(toolName)) {
    return baseDir
  }
  for (const text of shellCommandTexts(input)) {
    const beginIdx = text.indexOf(PATCH_BEGIN)
    if (beginIdx === -1) {
      continue
    }
    const endIdx = text.indexOf(PATCH_END_LINE, beginIdx)
    const afterEnd = endIdx === -1 ? '' : text.slice(endIdx + PATCH_END_LINE.length)
    const afterApply = APPLY_COMMAND.exec(afterEnd)
    const beforePatch = text.slice(0, beginIdx)
    const snippet = afterApply
      ? `${beforePatch}\n${afterEnd.slice(0, afterApply.index)}`
      : beforePatch
    return advanceShellDirectory(folder, baseDir, snippet)
  }
  return baseDir
}
