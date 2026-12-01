import { findClaudeExecutableIndex } from '../../../shared/agent-launch/startup/agent-resume-launch-command'
import { tokenizeStartupCommand } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'

export type WindowsCommandAccountResult =
  | {
      kind: 'resolved'
      env: Record<string, string>
      claudeConfigDirUnset: boolean
      explicitConfigDir: boolean
      cdDirs: readonly string[]
      command?: string
    }
  | { kind: 'unknown' }

const WINDOWS_IDENTITY_KEY_RE = /^(?:CLAUDE_CONFIG_DIR|HOME|USERPROFILE)$/i
const WINDOWS_IDENTITY_MENTION_RE = /\b(?:CLAUDE_CONFIG_DIR|USERPROFILE|HOME)\b/i

type WindowsSegment = { text: string; prevOp: string | null }

function splitWindowsCommandSegments(
  command: string,
  shell: 'cmd' | 'powershell'
): { ok: true; segments: WindowsSegment[] } | { ok: false } {
  const segments: WindowsSegment[] = []
  let start = 0
  let quote: "'" | '"' | null = null
  let prevOp: string | null = null
  const esc = shell === 'powershell' ? '`' : '^'

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote) {
      if (shell === 'powershell' && quote === '"' && ch === esc && i + 1 < command.length) {
        i++
        continue
      }
      if (ch === quote) {
        const doubled =
          (shell === 'powershell' && quote === "'") || (shell === 'cmd' && quote === '"')
        if (doubled && command[i + 1] === quote) {
          i++
          continue
        }
        quote = null
      }
      continue
    }
    if (ch === esc && i + 1 < command.length) {
      i++
      continue
    }
    if (ch === '"' || (shell === 'powershell' && ch === "'")) {
      quote = ch
      continue
    }
    if (ch === '(' || ch === ')' || ch === '|') {
      return { ok: false }
    }
    const isSep =
      ch === '\n' ||
      ch === '\r' ||
      (shell === 'powershell' ? ch === ';' : ch === '&') ||
      (shell === 'powershell' && ch === '&' && command[i + 1] === '&')
    if (!isSep) {
      continue
    }
    let op: string = ch
    let end = i
    if (ch === '\r' && command[i + 1] === '\n') {
      op = '\n'
      i++
    } else if (ch === '&' && command[i + 1] === '&') {
      op = '&&'
      i++
    }
    const text = command.slice(start, end)
    if (text.trim()) {
      segments.push({ text, prevOp })
      prevOp = op
    } else if (op !== '\n') {
      return { ok: false }
    }
    start = i + 1
  }
  if (quote) {
    return { ok: false }
  }
  const tail = command.slice(start)
  if (tail.trim()) {
    segments.push({ text: tail, prevOp })
  }
  return { ok: true, segments }
}

function deleteCaseInsensitive(env: Record<string, string>, targetKey: string): void {
  const upper = targetKey.toUpperCase()
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upper) {
      delete env[key]
    }
  }
}

function parsePowerShellValue(raw: string): { ok: true; value: string | null } | { ok: false } {
  const trimmed = raw.trim()
  if (!trimmed || /^(\$null|''|"")$/i.test(trimmed)) {
    return { ok: true, value: null }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return { ok: true, value: trimmed.slice(1, -1).replace(/''/g, "'") }
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    const inner = trimmed.slice(1, -1)
    if (/[$`]/.test(inner)) {
      return { ok: false }
    }
    return { ok: true, value: inner }
  }
  if (/[\s$`'"]/.test(trimmed)) {
    return { ok: false }
  }
  return { ok: true, value: trimmed }
}

/** Evaluate Windows cmd (`set`/`cd`) and PowerShell (`$env:`/`Remove-Item Env:`/`Set-Location`) account & directory overrides. */
export function resolveWindowsStartupAccountEnv(
  startupCommand: string,
  shell: 'cmd' | 'powershell',
  initial: { env: Record<string, string>; explicitConfigDir: boolean }
): WindowsCommandAccountResult {
  const split = splitWindowsCommandSegments(startupCommand, shell)
  if (!split.ok) {
    return { kind: 'unknown' }
  }
  const env = { ...initial.env }
  let explicitConfigDir = initial.explicitConfigDir
  let claudeConfigDirUnset = false
  const cdDirs: string[] = []
  let matchedCommand: string | undefined
  let matchedSignature: string | undefined

  for (const seg of split.segments) {
    const trimmed = seg.text.trim()
    if (!trimmed) {
      continue
    }
    if (shell === 'cmd') {
      const setMatch = /^set[ \t]+(.+)$/i.exec(trimmed)
      if (setMatch) {
        const body = setMatch[1].trim()
        const assignment =
          body.startsWith('"') && body.endsWith('"') && body.length >= 2 ? body.slice(1, -1) : body
        const eq = assignment.indexOf('=')
        if (eq > 0) {
          const key = assignment.slice(0, eq).trim()
          const val = assignment.slice(eq + 1)
          if (WINDOWS_IDENTITY_KEY_RE.test(key)) {
            if (key.toUpperCase() !== 'CLAUDE_CONFIG_DIR' || /[%!]/.test(val)) {
              return { kind: 'unknown' }
            }
            deleteCaseInsensitive(env, 'CLAUDE_CONFIG_DIR')
            if (val.trim()) {
              env.CLAUDE_CONFIG_DIR = val
              claudeConfigDirUnset = false
              explicitConfigDir = true
            } else {
              claudeConfigDirUnset = true
              explicitConfigDir = false
            }
          }
          continue
        }
        if (WINDOWS_IDENTITY_MENTION_RE.test(body)) {
          return { kind: 'unknown' }
        }
        continue
      }
      const cdMatch = /^(?:cd|chdir)(?:[ \t]+\/d)?[ \t]+(.+)$/i.exec(trimmed)
      if (cdMatch) {
        const parsed = tokenizeStartupCommand(cdMatch[1].trim(), 'cmd')
        if (
          !parsed.ok ||
          parsed.tokens.length !== 1 ||
          parsed.spans[0].divergesFromShell ||
          /[%!]/.test(parsed.tokens[0])
        ) {
          return { kind: 'unknown' }
        }
        cdDirs.push(parsed.tokens[0])
        continue
      }
    } else {
      const psEnvMatch = /^\$env:([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(.+)$/i.exec(trimmed)
      if (psEnvMatch) {
        const key = psEnvMatch[1]
        if (WINDOWS_IDENTITY_KEY_RE.test(key)) {
          const parsedVal = parsePowerShellValue(psEnvMatch[2])
          if (key.toUpperCase() !== 'CLAUDE_CONFIG_DIR' || !parsedVal.ok) {
            return { kind: 'unknown' }
          }
          deleteCaseInsensitive(env, 'CLAUDE_CONFIG_DIR')
          if (parsedVal.value && parsedVal.value.trim()) {
            env.CLAUDE_CONFIG_DIR = parsedVal.value
            claudeConfigDirUnset = false
            explicitConfigDir = true
          } else {
            claudeConfigDirUnset = true
            explicitConfigDir = false
          }
        }
        continue
      }
      const rmEnvMatch =
        /^(?:Remove-Item|rm|del|ri)[ \t]+(?:-LiteralPath[ \t]+|-Path[ \t]+)?['"]?Env:([A-Za-z_][A-Za-z0-9_]*)['"]?(?:[ \t]+.*)?$/i.exec(
          trimmed
        )
      if (rmEnvMatch) {
        const key = rmEnvMatch[1]
        if (WINDOWS_IDENTITY_KEY_RE.test(key)) {
          if (key.toUpperCase() !== 'CLAUDE_CONFIG_DIR') {
            return { kind: 'unknown' }
          }
          deleteCaseInsensitive(env, 'CLAUDE_CONFIG_DIR')
          claudeConfigDirUnset = true
          explicitConfigDir = false
        }
        continue
      }
      const slMatch = /^(?:Set-Location|cd|sl)[ \t]+(?:(?:-LiteralPath|-Path)[ \t]+)?(.+)$/i.exec(
        trimmed
      )
      if (slMatch) {
        const parsed = tokenizeStartupCommand(slMatch[1].trim(), 'powershell')
        if (
          !parsed.ok ||
          parsed.tokens.length !== 1 ||
          parsed.spans[0].divergesFromShell ||
          /[$`]/.test(parsed.tokens[0]) ||
          parsed.tokens[0].startsWith('~')
        ) {
          return { kind: 'unknown' }
        }
        cdDirs.push(parsed.tokens[0])
        continue
      }
    }

    const parsed = tokenizeStartupCommand(trimmed, shell)
    if (!parsed.ok) {
      return { kind: 'unknown' }
    }
    const idx = findClaudeExecutableIndex(parsed.tokens, shell)
    if (idx !== -1) {
      const signature = JSON.stringify([
        env.CLAUDE_CONFIG_DIR ?? null,
        claudeConfigDirUnset,
        cdDirs
      ])
      if (matchedSignature && matchedSignature !== signature) {
        return { kind: 'unknown' }
      }
      matchedSignature = signature
      matchedCommand = parsed.tokens[idx]
      continue
    }
    if (WINDOWS_IDENTITY_MENTION_RE.test(trimmed)) {
      return { kind: 'unknown' }
    }
  }

  return {
    kind: 'resolved',
    env,
    claudeConfigDirUnset,
    explicitConfigDir,
    cdDirs,
    command: matchedCommand
  }
}
