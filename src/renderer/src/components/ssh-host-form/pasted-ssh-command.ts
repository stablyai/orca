import { tokenizeCustomCommandTemplate } from '#shared/source-control/ai/generation/commit-message-prompt'
import { getRendererAppPlatform } from '../../app-shell/platform/renderer-app-platform'
import {
  applyParsedSshHostInput,
  parsePort,
  parseSshHostInput,
  type EditingTarget
} from './ssh-target-draft'

type ConnectionField = 'username' | 'port' | 'identityFile' | 'jumpHost'

const MAX_COMMAND_LENGTH = 4096
// Nothing the saved host needs is lost with these; any option not listed here or below stays as typed.
const DROPPED_FLAGS = /^-[ACNTfnqtv]*/
// ProxyCommand is left out on purpose: it runs a program, so it must never come from pasted text.
const FIELD_BY_OPTION = new Map<string, ConnectionField>([
  ['l', 'username'],
  ['p', 'port'],
  ['i', 'identityFile'],
  ['J', 'jumpHost'],
  ['user', 'username'],
  ['port', 'port'],
  ['identityfile', 'identityFile'],
  ['proxyjump', 'jumpHost']
])

function splitCommand(command: string): string[] | null {
  const isWindows = getRendererAppPlatform() === 'win32'
  const parsed = tokenizeCustomCommandTemplate(command, isWindows ? 'literal' : 'escape')
  if (!parsed.ok || (isWindows && /%\w+%/.test(command))) {
    return null
  }
  const { tokens, spans } = parsed
  // `[` alone is an IPv6 address.
  const needsShell = spans.some(
    (span, index) => span.divergesFromShell || (span.shellExpands && /[$`*?]/.test(tokens[index]))
  )
  // The field turns a line break into a space, so a line's trailing `\` leaves a blank or lone token.
  return needsShell
    ? null
    : tokens.map((token) => token.trim()).filter((token) => !/^[\\^]?$/.test(token))
}

function readConnection(
  words: string[]
): (Partial<Record<ConnectionField, string>> & { host: string }) | null {
  // ssh keeps the first value given, and reads options on both sides of the destination.
  const given: Partial<Record<ConnectionField, string>> = {}
  let host: string | undefined
  for (let word = words.shift(); word !== undefined; word = words.shift()) {
    if (!word.startsWith('-')) {
      if (host !== undefined) {
        break
      }
      const destination = parseSshHostInput(word)
      if (!destination || destination.invalidPort) {
        return null
      }
      host = destination.host
      given.username ??= destination.username
      given.port ??= destination.port?.toString()
      continue
    }
    const rest = word.replace(DROPPED_FLAGS, '')
    if (!rest) {
      continue
    }
    const value = rest.slice(1) || words.shift()
    const option = rest[0] === 'o' ? /^\s*(\w+)\s*[\s=]\s*(.+)$/s.exec(value ?? '') : null
    const field = FIELD_BY_OPTION.get(option ? option[1].toLowerCase() : rest[0])
    const setting = option ? option[2] : value
    if (!field || !setting) {
      return null
    }
    // ssh splits an -o value once more; and it tries every key, but the form holds one.
    if ((option && /["'\s]|\\\\/.test(setting)) || (field === 'identityFile' && given[field])) {
      return null
    }
    given[field] ??= setting
  }
  const isOptionOrNone = (value: string): boolean => /^(-|none$)/i.test(value)
  return host === undefined ||
    [host, ...Object.values(given)].some((value) => value !== undefined && isOptionOrNone(value)) ||
    (given.port !== undefined && parsePort(given.port) === undefined)
    ? null
    : { ...given, host }
}

/** Moves a pasted `ssh -p 2222 user@host` into the form's fields; a command they can't hold stays as typed. */
export function readPastedSshCommand(draft: EditingTarget): EditingTarget {
  if (draft.host.length > MAX_COMMAND_LENGTH) {
    return draft
  }
  const command = /^\s*(?:\$\s+)?ssh\s+(\S.*)$/s.exec(draft.host)?.[1]
  const words = command === undefined ? null : splitCommand(command)
  const given = words && readConnection(words)
  // A proxy command wins over a jump host, and must not be erased by a paste.
  if (!given || (given.jumpHost && draft.proxyCommand.trim())) {
    return draft
  }
  return {
    ...draft,
    host: given.host,
    username: given.username ?? draft.username,
    port: given.port ?? draft.port,
    identityFile: given.identityFile ?? draft.identityFile,
    jumpHost: given.jumpHost ?? draft.jumpHost
  }
}

export function applySshHostInput(draft: EditingTarget): EditingTarget {
  return applyParsedSshHostInput(readPastedSshCommand(draft))
}

/** The jump host sits under Advanced; opening that while a button is pressed would move the button. */
export function shouldRevealPastedJumpHost(
  draft: EditingTarget,
  focusMovedTo: EventTarget | null
): boolean {
  return (
    readPastedSshCommand(draft).jumpHost !== draft.jumpHost &&
    !(focusMovedTo instanceof HTMLButtonElement)
  )
}
