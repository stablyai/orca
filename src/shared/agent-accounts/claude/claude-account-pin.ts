import {
  CLAUDE_AUTH_ENV_VARS,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV,
  isAuthLikeCustomHeaders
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
const CLAUDE_CUSTOM_HEADERS_ENV = 'ANTHROPIC_CUSTOM_HEADERS'

type InheritedEnv = Readonly<Record<string, string | undefined>>

/** The value `name` launches with, the spawn env's over the inherited one; Windows reads env
 *  names in any case. */
function launchValue(env: Record<string, string>, inherited: InheritedEnv, name: string) {
  const read = (source: InheritedEnv) =>
    Object.entries(source).find(([key]) => key.toUpperCase() === name)?.[1]
  return read(env) ?? read(inherited)
}

function deleteNamed(env: Record<string, string>, names: readonly string[]): void {
  const named = new Set(names)
  for (const key of Object.keys(env)) {
    if (named.has(key.toUpperCase())) {
      delete env[key]
    }
  }
}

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
 * selection's pointer and restores the user's own folder, if any. `inherited` is the env the spawn
 * starts from. `apply: false` (a pane Orca cannot pin, such as WSL or SSH) applies no pin.
 */
export function applyClaudeAccountPinEnv(
  env: Record<string, string> | undefined,
  apply: boolean,
  inherited: InheritedEnv = {}
): { env: Record<string, string> | undefined; envToDelete: string[] } {
  const { [CLAUDE_ACCOUNT_PIN_ENV]: encoded, ...rest } = env ?? {}
  const pin = apply ? decodeClaudeAccountPin(encoded) : null
  if (!pin) {
    // Only a pin names the folder the shell functions launch in ahead of the selection.
    if (launchValue(rest, inherited, CLAUDE_PINNED_CONFIG_DIR_ENV) === undefined) {
      return { env: env && CLAUDE_ACCOUNT_PIN_ENV in env ? rest : env, envToDelete: [] }
    }
    deleteNamed(rest, [CLAUDE_PINNED_CONFIG_DIR_ENV])
    return { env: env && rest, envToDelete: [CLAUDE_PINNED_CONFIG_DIR_ENV] }
  }
  delete rest[CLAUDE_INJECTED_CONFIG_DIR_ENV]
  if (pin.kind === 'config-dir') {
    // An env login outranks the folder's own, and so does a credential header Claude sends.
    const authNames: string[] = [...CLAUDE_AUTH_ENV_VARS]
    const header = launchValue(rest, inherited, CLAUDE_CUSTOM_HEADERS_ENV)
    // A persistent daemon spawns from its own env, which may hold a header this process never saw.
    if (header === undefined || isAuthLikeCustomHeaders(header)) {
      authNames.push(CLAUDE_CUSTOM_HEADERS_ENV)
    } else {
      rest[CLAUDE_CUSTOM_HEADERS_ENV] = header
    }
    deleteNamed(rest, authNames)
    rest[CLAUDE_CONFIG_DIR_ENV] = pin.configDir
    rest[CLAUDE_PINNED_CONFIG_DIR_ENV] = pin.configDir
    return { env: rest, envToDelete: [CLAUDE_INJECTED_CONFIG_DIR_ENV, ...authNames] }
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
