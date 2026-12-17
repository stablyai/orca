import {
  CLAUDE_AUTH_ENV_VARS,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from './claude-profile-routing'

/** The Claude folder one terminal keeps for every launch, whatever the host selects later. */
export type ClaudeAccountPin =
  | { kind: 'config-dir'; configDir: string }
  | { kind: 'system-default' }

/** Carries a pin in a terminal's spawn env to the spawn step that lays it over the selection's env. */
export const CLAUDE_ACCOUNT_PIN_ENV = 'ORCA_CLAUDE_ACCOUNT_PIN'

/** A pinned terminal's Claude folder, which the `claude` shell functions launch in ahead of the
 *  selection and of a CLAUDE_CONFIG_DIR the user's startup files export. */
export const CLAUDE_PINNED_CONFIG_DIR_ENV = 'ORCA_CLAUDE_PINNED_CONFIG_DIR'

const CLAUDE_CONFIG_DIR_ENV = 'CLAUDE_CONFIG_DIR'
export const CLAUDE_OAUTH_TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN'

export function encodeClaudeAccountPin(pin: ClaudeAccountPin): string {
  return JSON.stringify(pin)
}

export function decodeClaudeAccountPin(value: string | undefined): ClaudeAccountPin | null {
  if (!value) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(value)
    if (typeof parsed !== 'object' || parsed === null || !('kind' in parsed)) {
      return null
    }
    if (parsed.kind === 'system-default') {
      return { kind: 'system-default' }
    }
    if (parsed.kind !== 'config-dir' || !('configDir' in parsed)) {
      return null
    }
    const { configDir } = parsed
    return typeof configDir === 'string' && configDir.trim()
      ? { kind: 'config-dir', configDir }
      : null
  } catch {
    return null
  }
}

/**
 * The spawn env with its pin, if any, laid over the selection's Claude routing; the marker never
 * reaches the shell. A folder pin also sets ORCA_CLAUDE_PINNED_CONFIG_DIR, which every `claude`
 * shell function launches in even after a startup file exports another CLAUDE_CONFIG_DIR, and cmd
 * reads CLAUDE_CONFIG_DIR directly, so one env works in every shell. System default drops the
 * selection's pointer and restores the user's own folder, if any.
 * `apply: false` (a pane Orca cannot pin, such as WSL or SSH) only strips the marker.
 */
export function applyClaudeAccountPinEnv(
  env: Record<string, string> | undefined,
  apply: boolean
): { env: Record<string, string> | undefined; envToDelete: string[] } {
  if (!env || !(CLAUDE_ACCOUNT_PIN_ENV in env)) {
    return { env, envToDelete: [] }
  }
  const { [CLAUDE_ACCOUNT_PIN_ENV]: encoded, ...rest } = env
  const pin = apply ? decodeClaudeAccountPin(encoded) : null
  if (!pin) {
    return { env: rest, envToDelete: [] }
  }
  delete rest[CLAUDE_INJECTED_CONFIG_DIR_ENV]
  if (pin.kind === 'config-dir') {
    // An env login outranks the folder's own; Windows reads env names in any case.
    const authNames = new Set<string>(CLAUDE_AUTH_ENV_VARS)
    for (const key of Object.keys(rest)) {
      if (authNames.has(key.toUpperCase())) {
        delete rest[key]
      }
    }
    rest[CLAUDE_CONFIG_DIR_ENV] = pin.configDir
    rest[CLAUDE_PINNED_CONFIG_DIR_ENV] = pin.configDir
    return { env: rest, envToDelete: [CLAUDE_INJECTED_CONFIG_DIR_ENV, ...CLAUDE_AUTH_ENV_VARS] }
  }
  delete rest[CLAUDE_PINNED_CONFIG_DIR_ENV]
  delete rest[CLAUDE_PROFILE_POINTER_ENV]
  const own = rest[CLAUDE_USER_CONFIG_DIR_ENV]
  if (own) {
    rest[CLAUDE_CONFIG_DIR_ENV] = own
    return {
      env: rest,
      envToDelete: [
        CLAUDE_INJECTED_CONFIG_DIR_ENV,
        CLAUDE_PINNED_CONFIG_DIR_ENV,
        CLAUDE_PROFILE_POINTER_ENV
      ]
    }
  }
  delete rest[CLAUDE_CONFIG_DIR_ENV]
  return {
    env: rest,
    envToDelete: [
      CLAUDE_INJECTED_CONFIG_DIR_ENV,
      CLAUDE_PINNED_CONFIG_DIR_ENV,
      CLAUDE_PROFILE_POINTER_ENV,
      CLAUDE_CONFIG_DIR_ENV
    ]
  }
}
