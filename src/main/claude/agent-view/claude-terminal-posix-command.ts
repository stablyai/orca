import { extractLeadingEnvAssignments } from '../../../shared/shell/launch/command-environment'
import { findClaudeExecutableIndex } from '../../../shared/agent-launch/startup/agent-resume-launch-command'
import { tokenizeStartupCommand } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { claudeTerminalCommandExecutable } from './claude-terminal-command-executable'
import { splitPosixCommandSegments } from './claude-terminal-posix-segments'
import {
  applyPosixSetKey,
  applyPosixShellBuiltin,
  expandsInPosixShell,
  isPosixIdentityKey,
  unwrapPosixEnvPrefix,
  type MutablePosixEnvState
} from './claude-terminal-posix-env-ops'

const POSIX_SHELL_KEYWORDS = new Set([
  'if',
  'then',
  'elif',
  'else',
  'fi',
  'for',
  'while',
  'until',
  'do',
  'done',
  'case',
  'esac',
  'in',
  '{',
  '}',
  '!'
])

export type PosixCommandAccountResult =
  | {
      kind: 'resolved'
      env: Record<string, string>
      claudeConfigDirUnset: boolean
      explicitConfigDir: boolean
      command?: string
    }
  | { kind: 'unknown' }

/** Evaluate POSIX command boundaries, `env` options (`-u`/`--unset`/`-i`), `unset`, and `export`. */
export function resolvePosixStartupAccountEnv(
  startupCommand: string,
  initial: MutablePosixEnvState,
  isWsl: boolean
): PosixCommandAccountResult {
  const split = splitPosixCommandSegments(startupCommand)
  if (!split.ok) {
    return { kind: 'unknown' }
  }
  const shellState: MutablePosixEnvState = { ...initial, env: { ...initial.env } }
  let matchedClaude: {
    env: Record<string, string>
    claudeConfigDirUnset: boolean
    explicitConfigDir: boolean
    command: string
    signature: string
  } | null = null
  let nonClaudeTouchedIdentity = false

  for (const rawSegment of split.segments) {
    const segment = rawSegment.replace(/\\\r?\n/g, '')
    const parsed = tokenizeStartupCommand(segment, 'posix')
    if (!parsed.ok) {
      return { kind: 'unknown' }
    }
    if (parsed.tokens.length === 0) {
      continue
    }
    if (POSIX_SHELL_KEYWORDS.has(parsed.tokens[0])) {
      return { kind: 'unknown' }
    }
    const outer = extractLeadingEnvAssignments(parsed.tokens)
    const outerCount = parsed.tokens.length - outer.rest.length
    const outerDiverges = parsed.spans.slice(0, outerCount).some((span) => span.divergesFromShell)
    if (outer.rest.length === 0) {
      if (outer.env) {
        if (outerDiverges) {
          return { kind: 'unknown' }
        }
        for (const [key, value] of Object.entries(outer.env)) {
          if (!isPosixIdentityKey(key, isWsl)) {
            continue
          }
          if (key === 'HOME' || expandsInPosixShell(value)) {
            return { kind: 'unknown' }
          }
          if (
            Object.hasOwn(shellState.env, key) &&
            applyPosixSetKey(shellState, key, value, isWsl) === 'unknown'
          ) {
            return { kind: 'unknown' }
          }
        }
      }
      continue
    }
    const headRaw = segment.slice(parsed.spans[outerCount].start, parsed.spans[outerCount].end)
    const headExec = claudeTerminalCommandExecutable(headRaw, 'posix') ?? outer.rest[0]
    if (outerCount === 0) {
      const builtin = applyPosixShellBuiltin(headExec, outer.rest, parsed.spans, shellState, isWsl)
      if (builtin === 'unknown') {
        return { kind: 'unknown' }
      }
      if (builtin === 'handled') {
        continue
      }
    }
    const cmdState: MutablePosixEnvState = { ...shellState, env: { ...shellState.env } }
    let cmdUnknown = outerDiverges
    let cmdTouchedIdentity = false
    for (const [key, value] of Object.entries(outer.env ?? {})) {
      cmdTouchedIdentity ||= isPosixIdentityKey(key, isWsl)
      if (applyPosixSetKey(cmdState, key, value, isWsl) === 'unknown') {
        cmdUnknown = true
      }
    }
    const unwrapped = unwrapPosixEnvPrefix(parsed.tokens, parsed.spans, outerCount, cmdState, isWsl)
    cmdUnknown ||= unwrapped.unknown
    cmdTouchedIdentity ||= unwrapped.touchedIdentity
    const execSpan = parsed.spans[unwrapped.cursor]
    const executable = claudeTerminalCommandExecutable(
      execSpan && segment.slice(execSpan.start, execSpan.end),
      'posix'
    )
    if (executable && findClaudeExecutableIndex([executable], 'posix') === 0) {
      if (cmdUnknown || (cmdState.homeUnset && !cmdState.env.CLAUDE_CONFIG_DIR)) {
        return { kind: 'unknown' }
      }
      const signature = JSON.stringify([
        cmdState.env.CLAUDE_CONFIG_DIR ?? null,
        cmdState.claudeConfigDirUnset,
        cmdState.env.HOME ?? null,
        isWsl ? (cmdState.env.WSLENV ?? null) : null
      ])
      if (matchedClaude && matchedClaude.signature !== signature) {
        return { kind: 'unknown' }
      }
      matchedClaude = {
        env: cmdState.env,
        claudeConfigDirUnset: cmdState.claudeConfigDirUnset,
        explicitConfigDir: cmdState.explicitConfigDir,
        command: executable,
        signature
      }
    } else if (cmdTouchedIdentity || cmdUnknown) {
      nonClaudeTouchedIdentity = true
    }
  }

  if (matchedClaude) {
    return { kind: 'resolved', ...matchedClaude }
  }
  if (nonClaudeTouchedIdentity || (shellState.homeUnset && !shellState.env.CLAUDE_CONFIG_DIR)) {
    return { kind: 'unknown' }
  }
  return {
    kind: 'resolved',
    env: shellState.env,
    claudeConfigDirUnset: shellState.claudeConfigDirUnset,
    explicitConfigDir: shellState.explicitConfigDir
  }
}
