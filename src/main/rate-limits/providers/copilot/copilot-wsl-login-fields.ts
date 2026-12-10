import { normalizeGitHubHost, type CopilotCliLogin } from './copilot-cli-config'

/**
 * Filters stdin to structure tokens from Copilot CLI's config.json: keys that open an object or
 * array, bare brackets and braces, and `login`/`host` string values. Nothing else in that file
 * leaves the distro. Bare strings are matched only so brackets inside them are not emitted.
 * Uses only POSIX ERE plus `-o`, which GNU grep, busybox and BSD grep all support.
 */
export const COPILOT_LOGIN_FIELDS_FILTER = `grep -oE '"[A-Za-z_]+"[[:space:]]*:[[:space:]]*([[{]|"[^"\\\\]*")|"[^"\\\\]*"|[][{}]' | grep -E '^"[A-Za-z_]+"[[:space:]]*:[[:space:]]*[[{]$|^"(login|host)"[[:space:]]*:|^[][{}]$'`

const SECTIONS = ['lastLoggedInUser', 'loggedInUsers', 'logged_in_users'] as const
type Section = (typeof SECTIONS)[number]
const KEYED = /^"([A-Za-z_]+)"\s*:\s*(?:([[{])|"([^"\\]*)")$/

type Frame = {
  key: string | null
  kind: '{' | '['
  /** Set for an object that is a signed-in user entry. */
  section?: Section
  login?: string
  host?: string
}

function asSection(key: string | null): Section | undefined {
  return SECTIONS.find((name) => name === key)
}

/** The CLI's own precedence: the last signed-in user, else the first saved one. */
export function parseCopilotLoginFields(lines: readonly string[]): CopilotCliLogin | null {
  const first = new Map<Section, CopilotCliLogin>()
  const stack: Frame[] = []
  const open = (key: string | null, kind: '{' | '['): void => {
    const parent = stack.at(-1)
    // Why: a user is the object named lastLoggedInUser, or an object directly inside a users array.
    const section =
      kind === '{'
        ? key !== null
          ? key === 'lastLoggedInUser' && stack.length === 1
            ? 'lastLoggedInUser'
            : undefined
          : parent?.kind === '[' && stack.length === 2
            ? asSection(parent.key)
            : undefined
        : undefined
    stack.push({ key, kind, section })
  }
  for (const raw of lines) {
    const line = raw.trim()
    if (line === '{' || line === '[') {
      open(null, line)
      continue
    }
    if (line === '}' || line === ']') {
      const frame = stack.pop()
      const login = frame?.login?.trim()
      // Why: login and host pair only inside one object; a missing host is github.com, as on Windows.
      if (frame?.section && login && !first.has(frame.section)) {
        first.set(frame.section, { login, host: normalizeGitHubHost(frame.host) })
      }
      continue
    }
    const match = KEYED.exec(line)
    if (!match) {
      continue
    }
    const [, key, opener, value] = match
    if (opener === '{' || opener === '[') {
      open(key, opener)
      continue
    }
    const frame = stack.at(-1)
    if (frame?.section && (key === 'login' || key === 'host') && frame[key] === undefined) {
      frame[key] = value
    }
  }
  for (const name of SECTIONS) {
    const login = first.get(name)
    if (login) {
      return login
    }
  }
  return null
}
