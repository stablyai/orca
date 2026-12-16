import { basename, dirname, isAbsolute, resolve } from 'node:path'
import {
  POSIX_BASEDIR_ABS_FROM_ARGV0,
  POSIX_BASEDIR_ABS_FROM_BASEDIR,
  POSIX_BASEDIR_REBIND_LINES,
  POSIX_BASEDIR_WIN_LINES,
  POSIX_DIRECT_BASEDIR_LINES,
  POSIX_LINK_BASEDIR_LINES,
  POSIX_LINK_REBIND_LINES,
  POSIX_SHIM_LINES
} from './codex-cli-static-shim-lines'

export const OFFICIAL_CODEX_NPM_ENTRY = /[\\/]node_modules[\\/]@openai[\\/]codex[\\/].+\.[cm]?js$/i
export const CODEX_NATIVE_BASENAME =
  /^(?:codex|\.codex-wrapped|codex-(?:aarch64|arm64|x86_64|x64)-(?:apple-darwin|unknown-linux-(?:musl|gnu)|pc-windows-msvc|darwin|linux|win32))(?:\.exe)?$/i
const NODE_INTERPRETER_BASENAME = /^(?:node|nodejs|bun|deno)(?:\.exe)?$/i

const STATIC_SHELL_SHEBANG =
  /^#!\s*(?:\/usr\/bin\/env\s+(?:sh|bash|dash)|(?:\/usr(?:\/local)?|\/nix\/store\/[^/\s]+)?\/bin\/(?:sh|bash|dash)(?:\s+-[eu]+)?)\s*$/
const LITERAL_EXPORT_LINE =
  /^export\s+[A-Za-z_][A-Za-z0-9_]*=(?:'[^'\r\n]*'|"[^"$`\\\r\n]*"|[^\s'"$`\\;&|<>]+)$/
const STRICT_TOKEN = /"([^"\\]*)"|'([^']*)'|([^\s"'\\]+)/g

const POSIX_SHIM_EXEC =
  /^exec\s+(?:(?:"\$basedir(?:_abs|_win)?\/node(?:\.exe)?"|node(?:\.exe)?)\s+)?(?:"\$basedir(?:_abs|_win)?\/([^"$`\r\n]+)"|"\$basedir(?:_abs|_win)?"\/'([^'\r\n]+)')\s+"\$@"$/
const POSIX_SHIM_NODE_EXEC =
  /^exec\s+(?:"\$basedir(?:_abs|_win)?\/node(?:\.exe)?"|node(?:\.exe)?)\s+/
const BASEDIR_VAR_ASSIGN = /(?:^|[\s;&|])(?:basedir(?:_abs|_win)?|link)=/

const CMD_ALLOWED_PERCENT =
  /^%(?:~dp0|dp0%|_prog%|PATHEXT(?::[^%\r\n]+)?%|COMSPEC%|NODE_PATH%|_ret%|\*)/i
const CMD_SHIM_INVOKE =
  /^(?:endLocal\s*&\s*goto\s+#_undefined_#\s*2>NUL\s*\|\|\s*title\s+%COMSPEC%\s*&\s*)?@?(?:"%_prog%"|"(?:%~dp0|%dp0%)[\\/]?node\.exe"|node)\s+"(?:%~dp0|%dp0%)[\\/]?([^"%*\r\n]+)"\s+%\*$/i
const CMD_BOILERPLATE =
  /^(?:@?ECHO off|GOTO start|:find_dp0|:start|SET dp0=%~dp0|EXIT \/b(?: %_ret%)?|@?SETLOCAL|@?ENDLOCAL|CALL :find_dp0|@?IF EXIST "(?:%~dp0|%dp0%)[\\/]?node\.exe" \(|@?IF NOT DEFINED NODE_PATH \(|\)\s*ELSE\s*\(|\)|SET "_prog=(?:(?:%~dp0|%dp0%)[\\/]?node\.exe|node)"|@?SET PATHEXT=%PATHEXT:[^%\r\n]+%|@?SET "NODE_PATH=[^"\r\n]*")$/i

export type StaticWrapperTarget = { target: string; isNpmEntry: boolean }

type BaseDirBindings = { link: boolean; basedir: boolean; basedirAbs: boolean; basedirWin: boolean }

function applyBaseDirBinding(
  normalized: string,
  b: BaseDirBindings
): 'applied' | 'invalid' | 'other' {
  if (normalized === 'link="$0"') {
    b.link = true
    return 'applied'
  }
  if (POSIX_LINK_REBIND_LINES.has(normalized)) {
    return b.link ? 'applied' : 'invalid'
  }
  if (POSIX_DIRECT_BASEDIR_LINES.has(normalized)) {
    b.basedir = true
    return 'applied'
  }
  if (POSIX_LINK_BASEDIR_LINES.has(normalized)) {
    if (!b.link) {
      return 'invalid'
    }
    b.basedir = true
    return 'applied'
  }
  if (normalized === 'basedir="$basedir_abs"') {
    if (!b.basedirAbs) {
      return 'invalid'
    }
    b.basedir = true
    return 'applied'
  }
  if (POSIX_BASEDIR_REBIND_LINES.has(normalized)) {
    return b.basedir ? 'applied' : 'invalid'
  }
  if (normalized === POSIX_BASEDIR_ABS_FROM_BASEDIR) {
    if (!b.basedir) {
      return 'invalid'
    }
    b.basedirAbs = true
    return 'applied'
  }
  if (normalized === POSIX_BASEDIR_ABS_FROM_ARGV0) {
    b.basedirAbs = true
    return 'applied'
  }
  if (POSIX_BASEDIR_WIN_LINES.has(normalized)) {
    if (!b.basedir) {
      return 'invalid'
    }
    b.basedirWin = true
    return 'applied'
  }
  return BASEDIR_VAR_ASSIGN.test(normalized) ? 'invalid' : 'other'
}

const hasBoundExecVars = (line: string, b: BaseDirBindings): boolean =>
  (!/\$basedir\b/.test(line) || b.basedir) &&
  (!/\$basedir_abs\b/.test(line) || b.basedirAbs) &&
  (!/\$basedir_win\b/.test(line) || b.basedirWin)

function tokenizeStrictLine(line: string): string[] | null {
  const tokens: string[] = []
  let cursor = 0
  for (const match of line.matchAll(STRICT_TOKEN)) {
    const start = match.index
    if (
      (start > cursor && !/^\s+$/.test(line.slice(cursor, start))) ||
      (cursor > 0 && start === cursor)
    ) {
      return null
    }
    tokens.push(match[1] ?? match[2] ?? match[3]!)
    cursor = start + match[0].length
  }
  return /^\s*$/.test(line.slice(cursor)) ? tokens : null
}

function isSafeNodePathExport(line: string): boolean {
  if (!line.startsWith('export NODE_PATH=') || /[`()|;&<>]/.test(line)) {
    return false
  }
  const rhs = line.slice('export NODE_PATH='.length)
  const stripped = rhs
    .replace(/'[^'\r\n]*'/g, '')
    .replace(
      /"(?:[^"$`\\\r\n]|\$(?:basedir(?:_abs|_win)?|NODE_PATH)\b|\$\{(?:basedir(?:_abs|_win)?|NODE_PATH)\})*"/g,
      ''
    )
  return /^[:/]*$/.test(stripped)
}

function finalizePosixShimTarget(
  targets: ReadonlySet<string>,
  hasNodeExec: boolean,
  hasDirectExec: boolean
): StaticWrapperTarget | null {
  const [target] = targets
  if (targets.size !== 1 || !target || (hasNodeExec && hasDirectExec)) {
    return null
  }
  if (hasNodeExec) {
    return OFFICIAL_CODEX_NPM_ENTRY.test(target) ? { target, isNpmEntry: true } : null
  }
  return CODEX_NATIVE_BASENAME.test(basename(target)) ? { target, isNpmEntry: false } : null
}

export function parseStaticExecWrapperTarget(text: string): StaticWrapperTarget | null {
  if (text.includes('\0')) {
    return null
  }
  const rawLines = text.split(/\r?\n/)
  if (!STATIC_SHELL_SHEBANG.test(rawLines[0] ?? '')) {
    return null
  }
  const lines = rawLines
    .slice(1)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#'))
  if (lines.length === 0) {
    return null
  }
  for (let i = 0; i < lines.length - 1; i += 1) {
    if (!LITERAL_EXPORT_LINE.test(lines[i]!)) {
      return null
    }
  }
  const execLine = lines.at(-1)!
  if (/[`;&|<>]|\$\(/.test(execLine)) {
    return null
  }
  const tokens = tokenizeStrictLine(execLine)
  if (!tokens || tokens[0] !== 'exec' || tokens.length < 2) {
    return null
  }
  let cmdIndex = 1
  if (tokens[1] === '-a' && tokens.length >= 4) {
    const argv0 = tokens[2]!
    if (argv0 !== '$0' && /[$~]/.test(argv0)) {
      return null
    }
    cmdIndex = 3
  }
  const program = tokens[cmdIndex]!
  if (!isAbsolute(program) || /[$%~*?[\]]/.test(program)) {
    return null
  }
  const isForwardArg = (a: string): boolean => a === '$@' || a === '$*'
  if (CODEX_NATIVE_BASENAME.test(basename(program))) {
    return tokens.slice(cmdIndex + 1).every((a) => isForwardArg(a) || !/[$~]/.test(a))
      ? { target: program, isNpmEntry: false }
      : null
  }
  if (NODE_INTERPRETER_BASENAME.test(basename(program)) && tokens.length >= cmdIndex + 2) {
    const script = tokens[cmdIndex + 1]!
    if (
      isAbsolute(script) &&
      !/[$%~*?[\]]/.test(script) &&
      OFFICIAL_CODEX_NPM_ENTRY.test(script) &&
      tokens.slice(cmdIndex + 2).every(isForwardArg)
    ) {
      return { target: script, isNpmEntry: true }
    }
  }
  return null
}

/** Validates POSIX cmd-shims (marked pnpm `# cmd-shim-target=` or strict legacy boilerplate) with ordered basedir bindings. */
export function parseStaticPosixCmdShimTarget(
  text: string,
  wrapperPath: string
): StaticWrapperTarget | null {
  const rawLines = text.split(/\r?\n/)
  if (!/^#!(?:\/bin\/sh|\/usr\/bin\/env sh)\s*$/.test(rawLines[0] ?? '')) {
    return null
  }
  const bodyLines = rawLines.slice(1)
  if (bodyLines.some((l) => /^#\s*pnpm-shim-style=/i.test(l.trim()))) {
    return null
  }
  const markedPnpm = bodyLines.some((l) => /^#\s*cmd-shim-target=\S/.test(l.trim()))
  const bindings: BaseDirBindings = {
    link: false,
    basedir: false,
    basedirAbs: false,
    basedirWin: false
  }
  const targets = new Set<string>()
  let hasNodeExec = false
  let hasDirectExec = false
  for (const raw of bodyLines) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) {
      continue
    }
    const normalized = line.replace(/\s+/g, ' ')
    const bound = applyBaseDirBinding(normalized, bindings)
    if (bound === 'invalid') {
      return null
    }
    if (bound === 'applied') {
      continue
    }
    if (markedPnpm) {
      if (/\$\{?PWD\b|node_modules\/\.bin\b/.test(line)) {
        return null
      }
      if (!/\bexec\b/.test(line)) {
        if (/\bcodex\b/i.test(line) && !isSafeNodePathExport(line)) {
          return null
        }
        continue
      }
    } else if (POSIX_SHIM_LINES.has(normalized) || isSafeNodePathExport(line)) {
      continue
    }
    const match = POSIX_SHIM_EXEC.exec(line)
    if (!match || !hasBoundExecVars(line, bindings)) {
      return null
    }
    targets.add(resolve(dirname(wrapperPath), (match[1] ?? match[2]!).replace(/^\/+/, '')))
    if (POSIX_SHIM_NODE_EXEC.test(line)) {
      hasNodeExec = true
    } else {
      hasDirectExec = true
    }
  }
  return finalizePosixShimTarget(targets, hasNodeExec, hasDirectExec)
}

export function parseStaticWindowsCmdShimTarget(
  text: string,
  wrapperPath: string
): StaticWrapperTarget | null {
  if (!/\.cmd$/i.test(wrapperPath) || text.includes('!')) {
    return null
  }
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '%') {
      const match = CMD_ALLOWED_PERCENT.exec(text.slice(i))
      if (!match) {
        return null
      }
      i += match[0].length - 1
    }
  }
  const targets = new Set<string>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || CMD_BOILERPLATE.test(line)) {
      continue
    }
    const match = CMD_SHIM_INVOKE.exec(line)
    if (!match) {
      return null
    }
    targets.add(resolve(dirname(wrapperPath), match[1]!.replace(/\\/g, '/').replace(/^\/+/, '')))
  }
  const [target] = targets
  return targets.size === 1 && target && OFFICIAL_CODEX_NPM_ENTRY.test(target)
    ? { target, isNpmEntry: true }
    : null
}
