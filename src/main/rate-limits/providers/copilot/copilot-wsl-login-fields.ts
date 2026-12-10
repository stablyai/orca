import { normalizeGitHubHost, type CopilotCliLogin } from './copilot-cli-config'

/**
 * Filters stdin to key tokens from Copilot CLI's config.json: keys that open an object or array (the
 * section markers) and `login`/`host` string values. Nothing else in that file leaves the distro.
 */
export const COPILOT_LOGIN_FIELDS_FILTER = `grep -oE '"[A-Za-z_]+"[[:space:]]*:[[:space:]]*([[{]|"[^"\\\\]*")' | grep -E '^"[A-Za-z_]+"[[:space:]]*:[[:space:]]*[[{]|^"(login|host)"[[:space:]]*:'`

const SECTIONS = ['lastLoggedInUser', 'loggedInUsers', 'logged_in_users'] as const
type Section = (typeof SECTIONS)[number]
const TOKEN = /^"([A-Za-z_]+)"\s*:\s*(?:([[{])|"([^"\\]*)")$/

/** The CLI's own precedence: the last signed-in user, else the first saved one. */
export function parseCopilotLoginFields(lines: readonly string[]): CopilotCliLogin | null {
  const first = new Map<Section, { login?: string; host?: string }>()
  let section: Section | null = null
  for (const line of lines) {
    const match = TOKEN.exec(line.trim())
    if (!match) {
      continue
    }
    const [, key, opener, value] = match
    if (opener) {
      // Why: a user entry is flat, so any keyed object or array starts a different section.
      section = SECTIONS.find((name) => name === key) ?? null
      continue
    }
    if (!section) {
      continue
    }
    const entry = first.get(section) ?? {}
    const field = key === 'login' ? 'login' : 'host'
    if (entry[field] !== undefined) {
      // Why: a repeated field starts the next saved user; only the first entry counts.
      section = null
      continue
    }
    entry[field] = value
    first.set(section, entry)
  }
  for (const name of SECTIONS) {
    const login = first.get(name)?.login?.trim()
    if (login) {
      return { login, host: normalizeGitHubHost(first.get(name)?.host) }
    }
  }
  return null
}
