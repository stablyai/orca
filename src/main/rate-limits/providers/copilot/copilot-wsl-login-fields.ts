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

// The same tokenizer for distros that ship no awk (#65477). A character loop in shell is
// quadratic in line length, so a line longer than this fails the read like a broken awk would.
const SH_MAX_LINE_BYTES = 4096
const SECTION_KEYS = `'"lastLoggedInUser"' | '"loggedInUsers"' | '"logged_in_users"'`
const COPILOT_LOGIN_FIELDS_SH = String.raw`copilot_login_fields_sh() (
  LC_ALL=C; export LC_ALL
  in_blk=0; pkey=; colon=0; tab=$(printf '\t'); cr=$(printf '\r')
  while IFS= read -r line || [ -n "$line" ]; do
    [ "${'$'}{#line}" -le ${SH_MAX_LINE_BYTES} ] || exit 1
    in_str=0; esc=0; str=; keep=0
    while [ -n "$line" ]; do
      rest=${'$'}{line#?}; c=${'$'}{line%"$rest"}; line=$rest
      if [ "$in_blk" = 1 ]; then
        if [ "$c" = '*' ] && [ "${'$'}{line%"${'$'}{line#?}"}" = / ]; then in_blk=0; line=${'$'}{line#?}; fi
        continue
      fi
      if [ "$in_str" = 1 ]; then
        if [ "$keep" = 1 ]; then
          if [ "${'$'}{#str}" -lt 2048 ]; then str=$str$c; else keep=0; str=; fi
        fi
        if [ "$esc" = 1 ]; then esc=0
        elif [ "$c" = '\' ]; then esc=1
        elif [ "$c" = '"' ]; then
          in_str=0
          if [ "$colon" = 1 ]; then
            if [ "$keep" = 1 ]; then printf 'field:%s:%s\n' "$pkey" "$str"; fi
            pkey=; colon=0
          else
            case "$str" in (${SECTION_KEYS} | '"login"' | '"host"') pkey=$str;; (*) pkey=;; esac
          fi
        fi
        continue
      fi
      case "$c" in (' ' | "$tab" | "$cr") continue;; esac
      if [ "$c" = / ]; then
        nxt=${'$'}{line%"${'$'}{line#?}"}
        if [ "$nxt" = / ]; then break; fi
        if [ "$nxt" = '*' ]; then in_blk=1; line=${'$'}{line#?}; continue; fi
      fi
      if [ "$c" = '"' ]; then
        in_str=1; esc=0
        if [ "$colon" = 0 ] || [ "$pkey" = '"login"' ] || [ "$pkey" = '"host"' ]; then keep=1; str='"'; else keep=0; str=; fi
        continue
      fi
      if [ "$c" = : ]; then colon=1; continue; fi
      case "$c" in
        ('{' | '[')
          section=0
          if [ "$colon" = 1 ]; then case "$pkey" in (${SECTION_KEYS}) section=1;; esac; fi
          if [ "$section" = 1 ]; then printf 'field:%s:%s\n' "$pkey" "$c"; else printf 'field:%s\n' "$c"; fi
          pkey=; colon=0; continue;;
        ('}' | ']') printf 'field:%s\n' "$c"; pkey=; colon=0; continue;;
      esac
      pkey=; colon=0
    done
  done
)`

/**
 * Tokenizes JSONC on stdin in one POSIX awk pass, or the same pass in shell where the distro has
 * no awk (exit 127). Emits only structure braces/brackets, the sign-in section keys, and
 * `login`/`host` string values prefixed with `field:`; no tokens or other config keys/values
 * leave the distro. LC_ALL=C keeps byte indexing O(n) in GNU awk.
 */
export const COPILOT_LOGIN_FIELDS_FUNCTIONS = `${COPILOT_LOGIN_FIELDS_SH}
copilot_login_fields() {
  LC_ALL=C awk '${COPILOT_LOGIN_FIELDS_AWK}' < "$1"
  copilot_awk_status=$?
  [ "$copilot_awk_status" -eq 127 ] || return "$copilot_awk_status"
  copilot_login_fields_sh < "$1"
}`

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
