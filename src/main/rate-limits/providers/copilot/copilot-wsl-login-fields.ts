import { normalizeGitHubHost, type CopilotCliLogin } from './copilot-cli-config'

const COPILOT_LOGIN_FIELDS_AWK = String.raw`BEGIN { in_blk = 0; pkey = ""; colon = 0 }
{
  line = $0; n = length(line); i = 1; in_str = 0; esc = 0; str = ""; keep = 0
  while (i <= n) {
    c = substr(line, i, 1)
    if (in_blk) {
      if (c == "*" && substr(line, i + 1, 1) == "/") { in_blk = 0; i += 2 } else { i++ }
      continue
    }
    if (in_str) {
      if (keep) { if (length(str) < 2048) { str = str c } else { keep = 0; str = "" } }
      if (esc) { esc = 0 }
      else if (c == "\\") { esc = 1 }
      else if (c == "\"") {
        in_str = 0
        if (colon) {
          if (keep) print "field:" pkey ":" str
          pkey = ""; colon = 0
        } else if (str == "\"lastLoggedInUser\"" || str == "\"loggedInUsers\"" || str == "\"logged_in_users\"" || str == "\"login\"" || str == "\"host\"") {
          pkey = str
        } else { pkey = "" }
      }
      i++; continue
    }
    if (c == " " || c == "\t" || c == "\r") { i++; continue }
    if (c == "/") {
      nxt = substr(line, i + 1, 1)
      if (nxt == "/") break
      if (nxt == "*") { in_blk = 1; i += 2; continue }
    }
    if (c == "\"") {
      in_str = 1; esc = 0
      keep = (!colon || pkey == "\"login\"" || pkey == "\"host\"")
      str = keep ? "\"" : ""
      i++; continue
    }
    if (c == ":") { colon = 1; i++; continue }
    if (c == "{" || c == "[") {
      if (colon && (pkey == "\"lastLoggedInUser\"" || pkey == "\"loggedInUsers\"" || pkey == "\"logged_in_users\"")) print "field:" pkey ":" c
      else print "field:" c
      pkey = ""; colon = 0; i++; continue
    }
    if (c == "}" || c == "]") { print "field:" c; pkey = ""; colon = 0; i++; continue }
    pkey = ""; colon = 0; i++
  }
}`

/**
 * Tokenizes JSONC stdin in one POSIX awk pass and emits only structure braces/brackets, the
 * sign-in section keys, and `login`/`host` string values prefixed with `field:`; no tokens or
 * other config keys/values leave the distro. LC_ALL=C keeps byte indexing O(n) in GNU awk.
 */
export const COPILOT_LOGIN_FIELDS_FILTER = `LC_ALL=C awk '${COPILOT_LOGIN_FIELDS_AWK}'`

const SECTIONS = ['lastLoggedInUser', 'loggedInUsers', 'logged_in_users'] as const
type Section = (typeof SECTIONS)[number]
const KEYED = /^"([A-Za-z_]+)"\s*:\s*(?:([[{])|("(?:[^"\\]|\\.)*"))$/

type Frame = {
  key: string | null
  kind: '{' | '['
  /** Set for an object that is a signed-in user entry. */
  section?: Section
  login?: string
  host?: string
}

function asArraySection(key: string | null): Section | undefined {
  if (key === 'loggedInUsers' || key === 'logged_in_users') {
    return key
  }
  return undefined
}

function decodeJsonString(raw: string): string | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'string' ? parsed : null
  } catch {
    return null
  }
}

/** The CLI's own precedence: the last signed-in user, else the first saved one. */
export function parseCopilotLoginFields(lines: readonly string[]): CopilotCliLogin | null {
  const first = new Map<Section, CopilotCliLogin>()
  const stack: Frame[] = []
  const open = (key: string | null, kind: '{' | '['): void => {
    const parent = stack.at(-1)
    // Why: lastLoggedInUser is a top-level object; saved user lists are top-level arrays of objects.
    const section =
      kind === '{'
        ? key === 'lastLoggedInUser' && stack.length === 1
          ? 'lastLoggedInUser'
          : key === null && parent?.kind === '[' && stack.length === 2
            ? asArraySection(parent.key)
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
    const [, key, opener, rawValue] = match
    if (opener === '{' || opener === '[') {
      open(key, opener)
      continue
    }
    const frame = stack.at(-1)
    if (frame?.section && (key === 'login' || key === 'host') && frame[key] === undefined) {
      const decoded = rawValue ? decodeJsonString(rawValue) : null
      if (decoded !== null) {
        frame[key] = decoded
      }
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
