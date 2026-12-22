export type WslGuestAgentProfileHomes = {
  hermesHome?: string
  codexHome?: string
  piConfigDir?: string
}

export const WSL_GUEST_AGENT_PROFILE_HOME_ENV_KEYS = [
  ['HERMES_HOME', 'hermesHome'],
  ['CODEX_HOME', 'codexHome'],
  ['PI_CONFIG_DIR', 'piConfigDir']
] as const

const MAX_VALUE_LENGTH = 4_096

export const WSL_GUEST_AGENT_PROFILE_HOME_PRINTF_FORMAT = WSL_GUEST_AGENT_PROFILE_HOME_ENV_KEYS.map(
  () => '%s'
).join('\\0')

export const WSL_GUEST_AGENT_PROFILE_HOME_PRINTF_ARGS = WSL_GUEST_AGENT_PROFILE_HOME_ENV_KEYS.map(
  ([key]) => `"\${${key}:-}"`
).join(' ')

export function parseWslGuestAgentProfileHomes(
  fields: readonly string[]
): Readonly<WslGuestAgentProfileHomes> | null {
  const homes: WslGuestAgentProfileHomes = {}
  let found = false
  for (const [index, [, key]] of WSL_GUEST_AGENT_PROFILE_HOME_ENV_KEYS.entries()) {
    const raw = fields[index] ?? ''
    if (!raw || raw.length > MAX_VALUE_LENGTH || /[\n\r]/.test(raw)) {
      continue
    }
    const value = raw.trim()
    if (!value) {
      continue
    }
    homes[key] = value
    found = true
  }
  return found ? homes : null
}
