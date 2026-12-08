/** Shell command segmenter & tokenizer for Hybrid Agent File Protection PreToolUse guards. */

export const SHELL_WRAPPERS = new Set(['env', 'command', 'nohup', 'sudo', 'time', 'xargs'])
export const NESTED_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])
export const SHELL_COMPOUND_KEYWORDS = new Set(
  'if then else elif fi do done while until for in case esac select time ! coproc'.split(' ')
)

export const WRAPPER_VALUE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  env: new Set(['-u', '--unset', '-C', '--chdir']),
  sudo: new Set(
    '-u --user -g --group -h --host -p --prompt -r --role -t --type -C --close-from -D --chdir -R --chroot -T --command-timeout -U --other-user'.split(
      ' '
    )
  ),
  xargs: new Set(
    '-a --arg-file -d --delimiter -E -e -I -i -L -l --max-lines -n --max-args -P --max-procs -s --max-chars --process-slot-var'.split(
      ' '
    )
  ),
  time: new Set(['-f', '--format', '-o', '--output'])
}

export type ParsedShellSegments = { segments: string[]; unreliable: boolean }

function readBalancedParen(
  str: string,
  startAfterOpen: number
): { body: string; endIdx: number } | null {
  let depth = 1
  let quote: '"' | "'" | null = null
  for (let i = startAfterOpen; i < str.length; i += 1) {
    const ch = str[i]!
    if (quote) {
      if (ch === quote) {
        quote = null
      } else if (ch === '\\' && quote === '"' && i + 1 < str.length) {
        i += 1
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '\\' && i + 1 < str.length) {
      i += 1
      continue
    }
    if (ch === '(') {
      depth += 1
    } else if (ch === ')') {
      depth -= 1
      if (depth === 0) {
        return { body: str.slice(startAfterOpen, i), endIdx: i }
      }
    }
  }
  return null
}

function readBacktick(
  str: string,
  startAfterOpen: number
): { body: string; endIdx: number } | null {
  for (let i = startAfterOpen; i < str.length; i += 1) {
    const ch = str[i]!
    if (ch === '\\' && i + 1 < str.length) {
      i += 1
      continue
    }
    if (ch === '`') {
      return { body: str.slice(startAfterOpen, i), endIdx: i }
    }
  }
  return null
}

export function splitShellSegments(commandStr: string): ParsedShellSegments {
  const segments: string[] = []
  const extraBodies: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let unreliable = false

  for (let i = 0; i < commandStr.length; i += 1) {
    const ch = commandStr[i]!
    const next = commandStr[i + 1]
    if (quote === "'") {
      if (ch === "'") {
        quote = null
      }
      current += ch
      continue
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null
        current += ch
        continue
      }
      if (ch === '\\' && i + 1 < commandStr.length) {
        current += ch + commandStr[++i]!
        continue
      }
      if (ch === '$' && next === '(') {
        const sub = readBalancedParen(commandStr, i + 2)
        if (!sub) {
          unreliable = true
          break
        }
        extraBodies.push(sub.body)
        i = sub.endIdx
        continue
      }
      if (ch === '`') {
        const sub = readBacktick(commandStr, i + 1)
        if (!sub) {
          unreliable = true
          break
        }
        extraBodies.push(sub.body)
        i = sub.endIdx
        continue
      }
      current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === '\\' && i + 1 < commandStr.length) {
      current += ch + commandStr[++i]!
      continue
    }
    if (ch === '#' && (current.length === 0 || /\s/.test(current.at(-1)!))) {
      while (i + 1 < commandStr.length && commandStr[i + 1] !== '\n') {
        i += 1
      }
      continue
    }
    if (ch === '$' && next === '(') {
      const sub = readBalancedParen(commandStr, i + 2)
      if (!sub) {
        unreliable = true
        break
      }
      extraBodies.push(sub.body)
      i = sub.endIdx
      continue
    }
    if (ch === '`') {
      const sub = readBacktick(commandStr, i + 1)
      if (!sub) {
        unreliable = true
        break
      }
      extraBodies.push(sub.body)
      i = sub.endIdx
      continue
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      segments.push(current)
      current = ''
      i += 1
      continue
    }
    if (ch === '&') {
      const prev = i > 0 ? commandStr[i - 1] : ''
      if (prev !== '>' && prev !== '<' && next !== '>') {
        segments.push(current)
        current = ''
        continue
      }
    }
    if (ch === ';' || ch === '|' || ch === '\n' || ch === '(' || ch === ')') {
      segments.push(current)
      current = ''
      continue
    }
    if (ch === '{') {
      const trimmed = current.trim()
      const words = trimmed ? trimmed.split(/\s+/) : []
      let wi = 0
      while (wi < words.length && SHELL_COMPOUND_KEYWORDS.has(words[wi]!.toLowerCase())) {
        wi += 1
      }
      const isFuncHeader =
        wi < words.length && words[wi]!.toLowerCase() === 'function' && wi + 2 === words.length
      const isCoprocNamed =
        wi > 0 && words[wi - 1]!.toLowerCase() === 'coproc' && wi + 1 === words.length
      const isCmdGroupStart =
        isFuncHeader ||
        ((next === undefined || /\s/.test(next)) && (wi === words.length || isCoprocNamed))
      if (isCmdGroupStart) {
        segments.push(current)
        current = ''
        continue
      }
    }
    if (ch === '}') {
      const isCmdGroupEnd =
        (current.trim() === '' || /\s$/.test(current)) &&
        (next === undefined || /[\s;&|<>)]/.test(next))
      if (isCmdGroupEnd) {
        segments.push(current)
        current = ''
        continue
      }
    }
    current += ch
  }
  if (quote !== null) {
    unreliable = true
  }
  segments.push(current)
  for (const body of extraBodies) {
    const nested = splitShellSegments(body)
    segments.push(...nested.segments)
    if (nested.unreliable) {
      unreliable = true
    }
  }
  return { segments, unreliable }
}

export function tokenizeShellSegment(segment: string): string[] {
  const tokens: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let inWord = false
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!
    if (quote) {
      if (ch === quote) {
        quote = null
      } else if (ch === '\\' && quote === '"' && i + 1 < segment.length) {
        current += segment[++i]!
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      inWord = true
      continue
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current)
        current = ''
      }
      inWord = false
      continue
    }
    if (ch === '#' && !inWord) {
      break
    }
    inWord = true
    if (ch === '\\' && i + 1 < segment.length) {
      current += segment[++i]!
      continue
    }
    current += ch
  }
  if (current) {
    tokens.push(current)
  }
  return tokens
}

const COMMAND_KEYS = ['command', 'CommandLine', 'cmd', 'script'] as const
const CWD_KEYS = ['cwd', 'Cwd', 'workingDirectory', 'working_directory', 'workdir'] as const

function pickNonEmptyString(
  input: unknown,
  keys: readonly string[],
  preserveWhitespace = false
): string | undefined {
  if (typeof input !== 'object' || input === null) {
    return undefined
  }
  const rec = input as Record<string, unknown>
  for (const key of keys) {
    const val = rec[key]
    if (typeof val === 'string' && val.trim()) {
      return preserveWhitespace ? val : val.trim()
    }
  }
  return undefined
}

export const extractCommandString = (input: unknown): string | null =>
  typeof input === 'string' ? input : (pickNonEmptyString(input, COMMAND_KEYS) ?? null)

export const extractCwdFromInput = (input: unknown): string | undefined =>
  pickNonEmptyString(input, CWD_KEYS, true)
