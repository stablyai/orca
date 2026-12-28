import { tokenizeCustomCommandTemplate } from '#shared/source-control/ai/generation/commit-message-prompt'
import { getRendererAppPlatform } from '../../app-shell/platform/renderer-app-platform'
import { applyParsedSshHostInput, parseSshHostInput, type EditingTarget } from './ssh-target-draft'

type ConnectionField =
  | 'username'
  | 'port'
  | 'identityFile'
  | 'jumpHost'
  | 'proxyCommand'
  | 'gssapiAuthentication'

const FLAGS_WITH_VALUE = 'BbcDEeFIiJLlmOoPpQRSWw'
// These change which machine is reached, from where, or who signs in, and the form can't hold them.
const UNSUPPORTED_OPTIONS = new Set([
  'F',
  'P',
  'b',
  'B',
  'I',
  'hostname',
  'canonicalizehostname',
  'tag',
  'bindaddress',
  'bindinterface',
  'identityagent',
  'certificatefile',
  'pkcs11provider'
])
const FIELD_BY_OPTION = new Map<string, ConnectionField>([
  ['l', 'username'],
  ['p', 'port'],
  ['i', 'identityFile'],
  ['J', 'jumpHost'],
  ['user', 'username'],
  ['port', 'port'],
  ['identityfile', 'identityFile'],
  ['proxyjump', 'jumpHost'],
  ['proxycommand', 'proxyCommand'],
  ['gssapiauthentication', 'gssapiAuthentication']
])

function splitCommand(pasted: string): string[] | null {
  const isWindows = getRendererAppPlatform() === 'win32'
  const kept = isWindows ? /"[^"]*"|'[^']*'/ : /"(?:\\.|[^"\\])*"|'[^']*'|\\./
  // The field turns the line breaks of a command copied over several lines into spaces.
  const command = pasted.replace(
    new RegExp(`(${kept.source})|\\s[\\\\^\`]\\s+`, 'g'),
    (_match, asIs?: string) => asIs ?? ' '
  )
  const parsed = tokenizeCustomCommandTemplate(command, isWindows ? 'literal' : 'escape')
  if (!parsed.ok || (isWindows && /%\w+%/.test(command))) {
    return null
  }
  const { tokens, spans } = parsed
  // `[` alone is an IPv6 address.
  const needsShell = spans.some(
    (span, index) => span.divergesFromShell || (span.shellExpands && /[$`*?]/.test(tokens[index]))
  )
  return needsShell ? null : tokens
}

/** What one option sets: no field when it doesn't say where to connect, null when the form can't hold it. */
function readOption(
  flag: string,
  value: string | undefined
): { field?: ConnectionField; setting: string } | null {
  const option = flag === 'o' ? /^\s*([^\s=]+)[\s=]+(.+)$/s.exec(value ?? '') : null
  const name = option ? option[1].toLowerCase() : flag
  const setting = flag === 'o' ? option?.[2] : value
  if (!setting || UNSUPPORTED_OPTIONS.has(name)) {
    return null
  }
  const field = FIELD_BY_OPTION.get(name)
  if (!field) {
    return { setting }
  }
  if (field === 'gssapiAuthentication' && !/^(yes|true|no|false)$/i.test(setting)) {
    return null
  }
  const canBeNone = field === 'username' || field === 'port'
  if (!canBeNone && setting.toLowerCase() === 'none') {
    return null
  }
  if (!option || field === 'proxyCommand') {
    return { field, setting }
  }
  // ssh splits an -o value once more, but takes the quotes of a jump host as text.
  const quoted = field === 'jumpHost' ? null : /^(["'])(.*[^\\])\1$/s.exec(setting)
  const rest = quoted ? /["']|\\\\/ : /["'\s]|\\\\/
  const inner = quoted?.[2] ?? setting
  return rest.test(inner) ? null : { field, setting: inner }
}

/** Moves a pasted `ssh -p 2222 user@host` into the form's fields; null when they can't hold it. */
export function readPastedSshCommand(draft: EditingTarget): EditingTarget | null {
  const pasted = /^\s*(?:\$\s+)?(ssh\s+\S.*)$/s.exec(draft.host)?.[1]
  if (pasted === undefined) {
    return draft
  }
  const words = splitCommand(pasted)?.slice(1) ?? []
  // ssh keeps the first value given, and reads options on both sides of the destination.
  const given: Partial<Record<ConnectionField, string>> = {}
  let host: string | undefined
  for (let word = words.shift(); word !== undefined; word = words.shift()) {
    if (word === '--' || !word.startsWith('-')) {
      if (host !== undefined) {
        break
      }
      const destination: string = word === '--' ? (words.shift() ?? '') : word
      const read = parseSshHostInput(destination)
      // Only ssh:// carries a port; ssh takes the colon in `box:2222` as part of the host name.
      if (!read || ((read.port ?? read.invalidPort) && !/^ssh:\/\//i.test(destination))) {
        return null
      }
      host = read.invalidPort ? destination : read.host
      given.username ??= read.username
      given.port ??= read.port?.toString()
      if (word === '--') {
        break
      }
      continue
    }
    const at = [...word].findIndex((flag, index) => index > 0 && FLAGS_WITH_VALUE.includes(flag))
    if (word.slice(1, at === -1 ? undefined : at).includes('K')) {
      given.gssapiAuthentication = 'yes'
    }
    if (at === -1) {
      continue
    }
    const option = readOption(word[at], word.slice(at + 1) || words.shift())
    if (!option) {
      return null
    }
    const { field, setting } = option
    const isProxy = field === 'jumpHost' || field === 'proxyCommand'
    const hasProxy = given.jumpHost !== undefined || given.proxyCommand !== undefined
    // ssh tries every key, but the form holds one; and ssh refuses -J after another proxy.
    if ((field === 'identityFile' && given.identityFile) || (word[at] === 'J' && hasProxy)) {
      return null
    }
    if (field && !(isProxy && hasProxy)) {
      given[field] ??= setting
    }
  }
  if (host === undefined) {
    return null
  }
  const hasProxy = given.jumpHost !== undefined || given.proxyCommand !== undefined
  return {
    ...draft,
    host,
    username: given.username ?? draft.username,
    port: given.port ?? draft.port,
    pinnedPort: given.port ?? draft.pinnedPort,
    identityFile: given.identityFile ?? draft.identityFile,
    gssapiAuthentication: given.gssapiAuthentication
      ? /^(yes|true)$/i.test(given.gssapiAuthentication)
      : draft.gssapiAuthentication,
    jumpHost: hasProxy ? (given.jumpHost ?? '') : draft.jumpHost,
    proxyCommand: hasProxy ? (given.proxyCommand ?? '') : draft.proxyCommand
  }
}

export function applySshHostInput(draft: EditingTarget): EditingTarget {
  const read = readPastedSshCommand(draft)
  return read ? applyParsedSshHostInput(read) : draft
}
