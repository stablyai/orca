import type { CommandTokenSpan } from '../../../shared/source-control/ai/generation/commit-message-prompt'

const ENV_VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

export type MutablePosixEnvState = {
  env: Record<string, string>
  claudeConfigDirUnset: boolean
  homeUnset: boolean
  explicitConfigDir: boolean
}

export type PosixBuiltinResult =
  | { kind: 'handled'; touchedIdentity: boolean }
  | { kind: 'not-builtin' }
  | { kind: 'unknown' }

export const expandsInPosixShell = (value: string): boolean => /[$`]|(?:^|:)~/.test(value)
export const isPosixIdentityKey = (key: string, isWsl: boolean): boolean =>
  key === 'CLAUDE_CONFIG_DIR' || key === 'HOME' || (isWsl && key === 'WSLENV')

function stripWslEnvKey(env: Record<string, string>, key: string): void {
  if (env.WSLENV !== undefined) {
    env.WSLENV = env.WSLENV.split(':')
      .filter((token) => token.split('/')[0] !== key)
      .join(':')
  }
}

export function applyPosixUnsetKey(state: MutablePosixEnvState, key: string, isWsl: boolean): void {
  delete state.env[key]
  if (key === 'CLAUDE_CONFIG_DIR') {
    state.claudeConfigDirUnset = true
    state.explicitConfigDir = false
    if (isWsl) {
      stripWslEnvKey(state.env, 'CLAUDE_CONFIG_DIR')
    }
  } else if (key === 'HOME') {
    state.homeUnset = true
  }
}

export function applyPosixSetKey(
  state: MutablePosixEnvState,
  key: string,
  value: string,
  isWsl: boolean
): 'ok' | 'unknown' {
  if (key === 'HOME') {
    return 'unknown'
  }
  if (key === 'CLAUDE_CONFIG_DIR' || (isWsl && key === 'WSLENV')) {
    if (expandsInPosixShell(value)) {
      return 'unknown'
    }
    state.env[key] = value
    if (key === 'CLAUDE_CONFIG_DIR') {
      state.claudeConfigDirUnset = false
      state.explicitConfigDir = value.trim().length > 0
      if (isWsl) {
        stripWslEnvKey(state.env, 'CLAUDE_CONFIG_DIR')
      }
    }
    return 'ok'
  }
  if (!expandsInPosixShell(value)) {
    state.env[key] = value
    if (isWsl) {
      stripWslEnvKey(state.env, key)
    }
  }
  return 'ok'
}

export function applyPosixShellBuiltin(
  headExec: string,
  rest: readonly string[],
  spans: readonly CommandTokenSpan[],
  state: MutablePosixEnvState,
  isWsl: boolean
): PosixBuiltinResult {
  if (headExec === 'unset' || (headExec === 'builtin' && rest[1] === 'unset')) {
    const offset = headExec === 'builtin' ? 1 : 0
    const args = headExec === 'builtin' ? rest.slice(1) : rest
    let functionsOnly = false
    let endFlags = false
    let touchedIdentity = false
    for (let i = 1; i < args.length; i++) {
      const arg = args[i]
      if (!endFlags && arg === '--') {
        endFlags = true
      } else if (!endFlags && arg.startsWith('-') && arg.length > 1) {
        if (arg.includes('f')) {
          functionsOnly = true
        }
        if (arg.includes('v')) {
          functionsOnly = false
        }
      } else if (!functionsOnly) {
        if (spans[i + offset]?.divergesFromShell || expandsInPosixShell(arg)) {
          return { kind: 'unknown' }
        }
        if (ENV_VAR_NAME.test(arg)) {
          touchedIdentity ||= isPosixIdentityKey(arg, isWsl)
          applyPosixUnsetKey(state, arg, isWsl)
        }
      }
    }
    return { kind: 'handled', touchedIdentity }
  }
  if (headExec === 'export') {
    let unexport = false
    let endFlags = false
    let touchedIdentity = false
    for (let i = 1; i < rest.length; i++) {
      const arg = rest[i]
      if (!endFlags && arg === '--') {
        endFlags = true
      } else if (!endFlags && arg.startsWith('-') && arg.length > 1) {
        unexport ||= arg.includes('n')
      } else {
        const eq = arg.indexOf('=')
        const key = eq > 0 ? arg.slice(0, eq) : arg
        if (expandsInPosixShell(key) || (eq <= 0 && spans[i]?.divergesFromShell)) {
          return { kind: 'unknown' }
        }
        if (unexport) {
          // `export -n NAME` and `export -n NAME=value` both remove the export attribute from child processes.
          if (ENV_VAR_NAME.test(key)) {
            touchedIdentity ||= isPosixIdentityKey(key, isWsl)
            applyPosixUnsetKey(state, key, isWsl)
          }
        } else if (eq > 0) {
          if (isPosixIdentityKey(key, isWsl)) {
            touchedIdentity = true
            if (
              spans[i].divergesFromShell ||
              applyPosixSetKey(state, key, arg.slice(eq + 1), isWsl) === 'unknown'
            ) {
              return { kind: 'unknown' }
            }
          }
        } else if (ENV_VAR_NAME.test(key) && isPosixIdentityKey(key, isWsl)) {
          touchedIdentity = true
          if (!Object.hasOwn(state.env, key)) {
            return { kind: 'unknown' }
          }
        }
      }
    }
    return { kind: 'handled', touchedIdentity }
  }
  if (headExec === 'set') {
    let erase = false
    let endFlags = false
    const names: string[] = []
    for (let i = 1; i < rest.length; i++) {
      const arg = rest[i]
      if (!endFlags && arg === '--') {
        endFlags = true
      } else if (!endFlags && arg.startsWith('-')) {
        erase ||= arg === '--erase' || (!arg.startsWith('--') && arg.includes('e'))
      } else {
        if (erase && (spans[i]?.divergesFromShell || expandsInPosixShell(arg))) {
          return { kind: 'unknown' }
        }
        if (ENV_VAR_NAME.test(arg)) {
          names.push(arg)
        }
      }
    }
    if (erase) {
      let touchedIdentity = false
      for (const name of names) {
        touchedIdentity ||= isPosixIdentityKey(name, isWsl)
        applyPosixUnsetKey(state, name, isWsl)
      }
      return { kind: 'handled', touchedIdentity }
    }
  }
  return { kind: 'not-builtin' }
}

export function unwrapPosixEnvPrefix(
  tokens: readonly string[],
  spans: readonly CommandTokenSpan[],
  startCursor: number,
  state: MutablePosixEnvState,
  isWsl: boolean
): { cursor: number; unknown: boolean; touchedIdentity: boolean } {
  let cursor = startCursor
  let unknown = false
  let touchedIdentity = false
  while (cursor < tokens.length) {
    const token = tokens[cursor]
    if (token === 'command') {
      cursor += tokens[cursor + 1] === '--' ? 2 : 1
      continue
    }
    if (token.split('/').at(-1) !== 'env') {
      break
    }
    unknown ||= spans[cursor].divergesFromShell
    cursor++
    while (cursor < tokens.length) {
      const arg = tokens[cursor]
      if (arg === '--') {
        cursor++
        break
      }
      if (arg === '-' || arg === '-i' || arg === '--ignore-environment') {
        touchedIdentity = true
        state.env = {}
        state.claudeConfigDirUnset = true
        state.homeUnset = true
        state.explicitConfigDir = false
        cursor++
        continue
      }
      const unsetInline = arg.startsWith('--unset=')
        ? arg.slice('--unset='.length)
        : arg.startsWith('-u') && arg.length > 2
          ? arg.slice(2)
          : undefined
      if (unsetInline !== undefined) {
        if (!unsetInline || spans[cursor].divergesFromShell) {
          unknown = true
        } else {
          touchedIdentity ||= isPosixIdentityKey(unsetInline, isWsl)
          applyPosixUnsetKey(state, unsetInline, isWsl)
        }
        cursor++
        continue
      }
      if (arg === '-u' || arg === '--unset') {
        const target = tokens[cursor + 1]
        if (!target || spans[cursor + 1]?.divergesFromShell) {
          unknown = true
          cursor++
          break
        }
        touchedIdentity ||= isPosixIdentityKey(target, isWsl)
        applyPosixUnsetKey(state, target, isWsl)
        cursor += 2
        continue
      }
      if (arg === '-P' && cursor + 1 < tokens.length) {
        cursor += 2
        continue
      }
      if (arg.startsWith('-')) {
        unknown = true
        break
      }
      break
    }
    while (cursor < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[cursor])) {
      unknown ||= spans[cursor].divergesFromShell
      const eq = tokens[cursor].indexOf('=')
      const key = tokens[cursor].slice(0, eq)
      touchedIdentity ||= isPosixIdentityKey(key, isWsl)
      if (applyPosixSetKey(state, key, tokens[cursor].slice(eq + 1), isWsl) === 'unknown') {
        unknown = true
      }
      cursor++
    }
  }
  return { cursor, unknown, touchedIdentity }
}
