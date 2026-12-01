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

function splitWindowsCommandSegments(
  command: string,
  shell: 'cmd' | 'powershell'
): { ok: true; segments: string[] } | { ok: false } {
  const segments: string[] = []
  let start = 0
  let quote: "'" | '"' | null = null
  const esc = shell === 'powershell' ? '`' : '^'
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote) {
      if (shell === 'powershell' && quote === '"' && ch === esc && i + 1 < command.length) {
        i++
      } else if (ch === quote) {
        const doubled =
          (shell === 'powershell' && quote === "'") || (shell === 'cmd' && quote === '"')
        if (doubled && command[i + 1] === quote) {
          i++
        } else {
          quote = null
        }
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
    const end = i
    if ((ch === '\r' && command[i + 1] === '\n') || (ch === '&' && command[i + 1] === '&')) {
      i++
    }
    const text = command.slice(start, end)
    if (text.trim()) {
      segments.push(text)
    } else if (ch !== '\n' && ch !== '\r') {
      return { ok: false }
    }
    start = i + 1
  }
  if (quote) {
    return { ok: false }
  }
  const tail = command.slice(start)
  if (tail.trim()) {
    segments.push(tail)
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
    return /[$`]/.test(inner) ? { ok: false } : { ok: true, value: inner }
  }
  return /[\s$`'"]/.test(trimmed) ? { ok: false } : { ok: true, value: trimmed }
}

/** Reject `-WhatIf`, `-Confirm`, or any unknown parameters on `Remove-Item Env:<KEY>`. */
function hasOnlySafeRemoveItemFlags(tail: string): boolean {
  const tokens = tail.trim() ? tail.trim().split(/\s+/) : []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i].toLowerCase()
    if (token === '-force') {
      continue
    }
    if (token === '-erroraction' || token === '-ea') {
      const next = tokens[i + 1]?.toLowerCase()
      if (next === 'silentlycontinue' || next === 'ignore') {
        i++
        continue
      }
    }
    return false
  }
  return true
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
  let matchedClaude: {
    env: Record<string, string>
    claudeConfigDirUnset: boolean
    explicitConfigDir: boolean
    cdDirs: string[]
    command: string
    signature: string
  } | null = null

  const applyConfigDir = (value: string | null): void => {
    deleteCaseInsensitive(env, 'CLAUDE_CONFIG_DIR')
    if (value && value.trim()) {
      env.CLAUDE_CONFIG_DIR = value
      claudeConfigDirUnset = false
      explicitConfigDir = true
    } else {
      claudeConfigDirUnset = true
      explicitConfigDir = false
    }
  }

  for (const raw of split.segments) {
    const trimmed = raw.trim()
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
            applyConfigDir(val)
          }
          continue
        }
        if (WINDOWS_IDENTITY_MENTION_RE.test(body)) {
          return { kind: 'unknown' }
        }
        continue
      }
      const cdMatch = /^(?:cd|chdir)([ \t]+\/d)?[ \t]+(.+)$/i.exec(trimmed)
      if (cdMatch) {
        const parsed = tokenizeStartupCommand(cdMatch[2].trim(), 'cmd')
        if (
          !parsed.ok ||
          parsed.tokens.length !== 1 ||
          parsed.spans[0].divergesFromShell ||
          /[%!]/.test(parsed.tokens[0]) ||
          (!cdMatch[1] && /^[A-Za-z]:/.test(parsed.tokens[0]))
        ) {
          return { kind: 'unknown' }
        }
        cdDirs.push(parsed.tokens[0])
        continue
      }
    } else {
      const psEnvMatch = /^\$env:([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(.+)$/i.exec(trimmed)
      if (psEnvMatch) {
        if (WINDOWS_IDENTITY_KEY_RE.test(psEnvMatch[1])) {
          const parsedVal = parsePowerShellValue(psEnvMatch[2])
          if (psEnvMatch[1].toUpperCase() !== 'CLAUDE_CONFIG_DIR' || !parsedVal.ok) {
            return { kind: 'unknown' }
          }
          applyConfigDir(parsedVal.value)
        }
        continue
      }
      const rmEnvMatch =
        /^(?:Remove-Item|rm|del|ri)[ \t]+(?:-LiteralPath[ \t]+|-Path[ \t]+)?['"]?Env:([A-Za-z_][A-Za-z0-9_]*)['"]?(.*)$/i.exec(
          trimmed
        )
      if (rmEnvMatch) {
        if (WINDOWS_IDENTITY_KEY_RE.test(rmEnvMatch[1])) {
          if (
            rmEnvMatch[1].toUpperCase() !== 'CLAUDE_CONFIG_DIR' ||
            !hasOnlySafeRemoveItemFlags(rmEnvMatch[2])
          ) {
            return { kind: 'unknown' }
          }
          applyConfigDir(null)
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

    const commandText =
      shell === 'powershell' && /^&[ \t]+/.test(trimmed) ? trimmed.replace(/^&[ \t]+/, '') : trimmed
    const parsed = tokenizeStartupCommand(commandText, shell)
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
      if (matchedClaude && matchedClaude.signature !== signature) {
        return { kind: 'unknown' }
      }
      matchedClaude = {
        env: { ...env },
        claudeConfigDirUnset,
        explicitConfigDir,
        cdDirs: [...cdDirs],
        command: parsed.tokens[idx],
        signature
      }
      continue
    }
    if (WINDOWS_IDENTITY_MENTION_RE.test(trimmed)) {
      return { kind: 'unknown' }
    }
  }

  return matchedClaude
    ? {
        kind: 'resolved',
        env: matchedClaude.env,
        claudeConfigDirUnset: matchedClaude.claudeConfigDirUnset,
        explicitConfigDir: matchedClaude.explicitConfigDir,
        cdDirs: matchedClaude.cdDirs,
        command: matchedClaude.command
      }
    : { kind: 'resolved', env, claudeConfigDirUnset, explicitConfigDir, cdDirs }
}
