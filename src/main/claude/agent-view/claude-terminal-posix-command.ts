import { extractLeadingEnvAssignments } from '../../../shared/shell/launch/command-environment'
import { findClaudeExecutableIndex } from '../../../shared/agent-launch/startup/agent-resume-launch-command'
import { tokenizeStartupCommand } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { claudeTerminalCommandExecutable } from './claude-terminal-command-executable'
import {
  computeAsyncListMask,
  parseStaticPosixCdDir,
  splitPosixCommandSegments,
  type PosixCommandSegment
} from './claude-terminal-posix-segments'
import {
  applyPosixSetKey,
  applyPosixShellBuiltin,
  applyPosixUnsetKey,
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

const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

export type PosixCommandAccountResult =
  | {
      kind: 'resolved'
      env: Record<string, string>
      claudeConfigDirUnset: boolean
      explicitConfigDir: boolean
      cdDirs: readonly string[]
      command?: string
    }
  | { kind: 'unknown' }

/** Match Orca's dual fish/sh `clearEnvCommand` pair (`command test -n "$fish_pid" && set --erase -g X; command test -z "$fish_pid" && unset X`). */
function matchOrcaClearEnvPair(
  segments: readonly PosixCommandSegment[],
  index: number,
  inAsyncList: readonly boolean[]
): string[] | null {
  const s0 = segments[index]
  const s1 = segments[index + 1]
  const s2 = segments[index + 2]
  const s3 = segments[index + 3]
  if (!s0 || !s1 || !s2 || !s3 || inAsyncList[index] || inAsyncList[index + 3]) {
    return null
  }
  if (
    s0.prevOp === '&&' ||
    s0.prevOp === '||' ||
    s0.prevOp === '|' ||
    s0.nextOp !== '&&' ||
    s1.nextOp !== ';' ||
    s2.nextOp !== '&&' ||
    s3.nextOp === '|' ||
    s3.nextOp === '&'
  ) {
    return null
  }
  if (
    s0.text.trim() !== 'command test -n "$fish_pid"' ||
    s2.text.trim() !== 'command test -z "$fish_pid"'
  ) {
    return null
  }
  const fishMatch = /^set --erase -g ([A-Za-z_][A-Za-z0-9_]*(?: [A-Za-z_][A-Za-z0-9_]*)*)$/.exec(
    s1.text.trim()
  )
  const shMatch = /^unset ([A-Za-z_][A-Za-z0-9_]*(?: [A-Za-z_][A-Za-z0-9_]*)*)$/.exec(
    s3.text.trim()
  )
  if (!fishMatch || !shMatch || fishMatch[1] !== shMatch[1]) {
    return null
  }
  const names = shMatch[1].split(' ')
  return names.every((name) => ENV_VAR_NAME.test(name)) ? names : null
}

/** Evaluate POSIX command boundaries, `env` options (`-u`/`--unset`/`-i`), `unset`, `export`, and `cd`. */
export function resolvePosixStartupAccountEnv(
  startupCommand: string,
  initial: MutablePosixEnvState,
  isWsl: boolean
): PosixCommandAccountResult {
  const split = splitPosixCommandSegments(startupCommand)
  if (!split.ok) {
    return { kind: 'unknown' }
  }
  const inAsyncList = computeAsyncListMask(split.segments)
  const shellState: MutablePosixEnvState = { ...initial, env: { ...initial.env } }
  const cdDirs: string[] = []
  let matchedClaude: {
    env: Record<string, string>
    claudeConfigDirUnset: boolean
    explicitConfigDir: boolean
    cdDirs: string[]
    command: string
    signature: string
  } | null = null
  let nonClaudeTouchedIdentity = false

  for (let i = 0; i < split.segments.length; i++) {
    const clearEnvNames = matchOrcaClearEnvPair(split.segments, i, inAsyncList)
    if (clearEnvNames) {
      for (const name of clearEnvNames) {
        applyPosixUnsetKey(shellState, name, isWsl)
      }
      i += 3
      continue
    }
    const rawSegment = split.segments[i]
    // Segments immediately followed by `&` or `|` run in a subshell across both bash and zsh.
    const inIsolatedSubshell = rawSegment.nextOp === '&' || rawSegment.nextOp === '|'
    // Earlier async-list stages (`a && b &`) run in a subshell in bash but in the parent shell in zsh.
    const isEarlierAsyncListStage = inAsyncList[i] && !inIsolatedSubshell
    // Final pipeline stages run in a subshell in bash/dash, but in the parent shell in zsh.
    const isFinalPipelineStage =
      !inAsyncList[i] && rawSegment.prevOp === '|' && rawSegment.nextOp !== '|'
    const isConditional =
      !inAsyncList[i] && (rawSegment.prevOp === '&&' || rawSegment.prevOp === '||')
    const uncertainParentEffect = isConditional || isFinalPipelineStage || isEarlierAsyncListStage
    const segment = rawSegment.text.replace(/\\\r?\n/g, '')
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
      if (inIsolatedSubshell || !outer.env) {
        continue
      }
      if (uncertainParentEffect) {
        if (outerDiverges || Object.keys(outer.env).some((key) => isPosixIdentityKey(key, isWsl))) {
          return { kind: 'unknown' }
        }
        continue
      }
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
      continue
    }
    const headRaw = segment.slice(parsed.spans[outerCount].start, parsed.spans[outerCount].end)
    const headExec = claudeTerminalCommandExecutable(headRaw, 'posix') ?? outer.rest[0]
    if (outerCount === 0 && headExec === 'cd') {
      if (inIsolatedSubshell) {
        continue
      }
      if (uncertainParentEffect) {
        return { kind: 'unknown' }
      }
      const cd = parseStaticPosixCdDir(outer.rest, parsed.spans, expandsInPosixShell)
      if (!cd.ok) {
        return { kind: 'unknown' }
      }
      cdDirs.push(cd.dir)
      continue
    }
    if (outerCount === 0) {
      const targetState =
        inIsolatedSubshell || uncertainParentEffect
          ? { ...shellState, env: { ...shellState.env } }
          : shellState
      const builtin = applyPosixShellBuiltin(headExec, outer.rest, parsed.spans, targetState, isWsl)
      if (builtin.kind === 'unknown') {
        if (!inIsolatedSubshell) {
          return { kind: 'unknown' }
        }
        continue
      }
      if (builtin.kind === 'handled') {
        if (uncertainParentEffect && !inIsolatedSubshell && builtin.touchedIdentity) {
          return { kind: 'unknown' }
        }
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
        isWsl ? (cmdState.env.WSLENV ?? null) : null,
        cdDirs
      ])
      if (matchedClaude && matchedClaude.signature !== signature) {
        return { kind: 'unknown' }
      }
      matchedClaude = {
        env: cmdState.env,
        claudeConfigDirUnset: cmdState.claudeConfigDirUnset,
        explicitConfigDir: cmdState.explicitConfigDir,
        cdDirs: [...cdDirs],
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
    explicitConfigDir: shellState.explicitConfigDir,
    cdDirs
  }
}
