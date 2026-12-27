import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { resolveWrapperProbePrefixArgs } from '#shared/agent-launch/catalog/agent-executable-identity'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import {
  isLiveProcessState,
  matchVerificationAgentInCommandTokens
} from './foreground-agent-identity'

const BEGIN = 'ORCA_WSL_FOREGROUND_BEGIN'
const END = 'ORCA_WSL_FOREGROUND_END'
const SYSTEM_PATH = '/usr/bin:/bin'
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
// oxlint-disable-next-line no-control-regex -- process paths and names must not carry line/field controls.
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f]/

export type WslForegroundProcessRow = {
  pid: number
  ppid: number
  pgid: number
  tpgid: number
  tty: number
  startToken: string
  state: string
  comm: string
  executablePath: string
  cwd: string | null
  commandTokens: readonly string[]
}

export type WslForegroundAgentCandidate = {
  agent: TuiAgent
  paneKey: string
  pid: number
  startToken: string
  tty: number
  pgid: number
  tpgid: number
  executablePath: string
  cwd: string | null
  commandTokens: readonly string[]
}

export function buildWslForegroundProcessScript(paneKey: string): string {
  return [
    `export PATH=${quotePosixShell(SYSTEM_PATH)}`,
    `_orca_pane_key=${quotePosixShell(paneKey)}`,
    `echo ${BEGIN}`,
    "for e in $(grep -l -s 'ORCA_PANE_KEY=' /proc/[0-9]*/environ 2>/dev/null); do",
    '  d=${e%/environ}',
    '  p=${d#/proc/}',
    `  if ! tr '\\0' '\\n' < "$e" 2>/dev/null | grep -Fx "ORCA_PANE_KEY=$_orca_pane_key" >/dev/null 2>&1; then continue; fi`,
    '  s=$(cat "$d/stat" 2>/dev/null) || continue',
    '  r=${s##*) }',
    '  set -- $r',
    '  [ $# -ge 20 ] || continue',
    '  c=$(cat "$d/comm" 2>/dev/null) || continue',
    '  x=$(readlink "$d/exe" 2>/dev/null) || continue',
    '  w=$(readlink "$d/cwd" 2>/dev/null)',
    `  a=$(base64 < "$d/cmdline" 2>/dev/null | tr -d '\\n')`,
    `  printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$p" "$2" "$3" "$6" "$5" "\${20}" "$1" "$c" "$x" "$w" "b64:$a"`,
    'done',
    `echo ${END}`
  ].join('\n')
}

function decodeBase64Tokens(raw: string): string[] | null {
  if (raw.length > 0 && !BASE64_RE.test(raw)) {
    return null
  }
  const bytes = raw.length > 0 ? Buffer.from(raw, 'base64') : Buffer.alloc(0)
  const tokens: string[] = []
  let start = 0
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== 0) {
      continue
    }
    tokens.push(bytes.subarray(start, index).toString('utf8'))
    start = index + 1
  }
  if (start < bytes.length) {
    tokens.push(bytes.subarray(start).toString('utf8'))
  }
  return tokens
}

export function parseWslForegroundProcessRows(stdout: string): WslForegroundProcessRow[] | null {
  const lines = stdout.split('\n').map((line) => line.replace(/\r$/, ''))
  const begin = lines.indexOf(BEGIN)
  const end = lines.lastIndexOf(END)
  if (begin === -1 || end <= begin) {
    return null
  }
  const rows: WslForegroundProcessRow[] = []
  const seenPids = new Set<number>()
  for (const line of lines.slice(begin + 1, end)) {
    if (!line) {
      return null
    }
    const fields = line.split('\t')
    if (fields.length < 11 || fields.slice(0, 5).some((value) => !/^-?\d+$/.test(value))) {
      return null
    }
    const [pid, ppid, pgid, tpgid, tty] = fields.slice(0, 5).map(Number)
    if (
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      !Number.isSafeInteger(ppid) ||
      ppid < 0 ||
      !Number.isSafeInteger(pgid) ||
      pgid <= 0 ||
      !Number.isSafeInteger(tpgid) ||
      tpgid < -1 ||
      !Number.isSafeInteger(tty) ||
      tty < 0 ||
      seenPids.has(pid)
    ) {
      return null
    }
    const startToken = fields[5] ?? ''
    const state = fields[6] ?? ''
    const comm = fields[7] ?? ''
    const executablePath = fields[8] ?? ''
    const cwdValue = fields[9] ?? ''
    if (
      !/^\d+$/.test(startToken) ||
      !/^[A-Za-z][A-Za-z+]*$/.test(state) ||
      !comm ||
      CONTROL_CHARS_RE.test(comm) ||
      !executablePath.startsWith('/') ||
      CONTROL_CHARS_RE.test(executablePath) ||
      CONTROL_CHARS_RE.test(cwdValue)
    ) {
      return null
    }
    const commandField = fields[10] ?? ''
    let commandTokens: string[] | null
    if (commandField.startsWith('b64:')) {
      if (fields.length !== 11) {
        return null
      }
      commandTokens = decodeBase64Tokens(commandField.slice(4))
    } else {
      commandTokens = fields
        .slice(10)
        .join('\t')
        .split('\x1f')
        .filter((token, index, tokens) => token.length > 0 || index < tokens.length - 1)
    }
    if (!commandTokens) {
      return null
    }
    const trimmedTokens = trimCommandTokens(commandTokens, executablePath)
    seenPids.add(pid)
    rows.push({
      pid,
      ppid,
      pgid,
      tpgid,
      tty,
      startToken,
      state,
      comm,
      executablePath,
      cwd: cwdValue.startsWith('/') && !cwdValue.endsWith(' (deleted)') ? cwdValue : null,
      commandTokens: trimmedTokens
    })
  }
  return rows
}

function hasAncestor(
  row: WslForegroundProcessRow,
  predicate: (ancestor: WslForegroundProcessRow) => boolean,
  byPid: ReadonlyMap<number, WslForegroundProcessRow>
): boolean {
  const seen = new Set<number>()
  for (let current = byPid.get(row.ppid); current; current = byPid.get(current.ppid)) {
    if (seen.has(current.pid)) {
      return false
    }
    seen.add(current.pid)
    if (predicate(current)) {
      return true
    }
  }
  return false
}

function trimCommandTokens(tokens: readonly string[], executablePath: string): string[] {
  const first = tokens[0]
  if (!first) {
    return []
  }
  const wrapperPrefix = resolveWrapperProbePrefixArgs(executablePath, tokens.slice(1))
  return wrapperPrefix ? [first, ...wrapperPrefix] : [first]
}

export function selectWslForegroundAgentCandidate(
  rows: readonly WslForegroundProcessRow[],
  paneKey: string
): WslForegroundAgentCandidate | null {
  if (!paneKey) {
    return null
  }
  const byPid = new Map(rows.map((row) => [row.pid, row]))
  if (byPid.size !== rows.length) {
    return null
  }
  const shells = rows.filter(
    (row) =>
      isShellProcess(row.comm) &&
      !hasAncestor(row, (ancestor) => isShellProcess(ancestor.comm), byPid)
  )
  let foreground: readonly WslForegroundProcessRow[]
  if (shells.length === 1) {
    const shell = shells[0]
    if (!isLiveProcessState(shell.state) || shell.tty <= 0 || shell.tpgid <= 0 || shell.pgid <= 0) {
      return null
    }
    const children = new Map<number, WslForegroundProcessRow[]>()
    for (const row of rows) {
      const siblings = children.get(row.ppid) ?? []
      siblings.push(row)
      children.set(row.ppid, siblings)
    }
    const subtree = new Set<number>()
    const pending = [shell.pid]
    while (pending.length > 0) {
      const pid = pending.pop()!
      if (subtree.has(pid)) {
        continue
      }
      subtree.add(pid)
      for (const child of children.get(pid) ?? []) {
        pending.push(child.pid)
      }
    }
    foreground = rows.filter(
      (row) =>
        subtree.has(row.pid) &&
        row.pgid > 0 &&
        row.tpgid > 0 &&
        row.pgid === row.tpgid &&
        row.pgid === shell.tpgid &&
        row.tty === shell.tty &&
        isLiveProcessState(row.state)
    )
  } else if (shells.length === 0) {
    const roots = rows.filter((row) => !byPid.has(row.ppid))
    if (roots.length !== 1) {
      return null
    }
    const root = roots[0]
    if (
      isShellProcess(root.comm) ||
      !isLiveProcessState(root.state) ||
      root.tty <= 0 ||
      root.pgid <= 0 ||
      root.tpgid <= 0 ||
      root.pgid !== root.tpgid
    ) {
      return null
    }
    foreground = [root]
  } else {
    return null
  }
  if (foreground.length === 0 || foreground.some((row) => row.commandTokens.length === 0)) {
    return null
  }
  const matches = foreground.flatMap((row) => {
    const agent = matchVerificationAgentInCommandTokens(row.commandTokens, 'linux')
    return agent ? [{ agent, row }] : []
  })
  if (matches.length !== 1) {
    return null
  }
  const selected = matches[0]
  const row = selected.row
  if (
    !row.startToken ||
    !row.executablePath.startsWith('/') ||
    row.executablePath.endsWith(' (deleted)')
  ) {
    return null
  }
  return {
    agent: selected.agent,
    paneKey,
    pid: row.pid,
    startToken: row.startToken,
    tty: row.tty,
    pgid: row.pgid,
    tpgid: row.tpgid,
    executablePath: row.executablePath,
    cwd: row.cwd,
    commandTokens: trimCommandTokens(row.commandTokens, row.executablePath)
  }
}
