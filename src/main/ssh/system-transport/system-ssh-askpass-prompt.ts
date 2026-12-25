import type { SshCredentialKind } from '../connection/ssh-connection-callbacks'

export const MAX_ASKPASS_REQUEST_BYTES = 16 * 1024
export const ASKPASS_CLIENT_TIMEOUT_MS = 130_000

export type SystemSshAskpassClassification =
  | { action: 'notify-presence' }
  | { action: 'refuse' }
  | { action: 'prompt'; kind: SshCredentialKind; detail: string; echo: boolean }

const HOST_KEY_CONFIRM_PATTERNS = [
  /continue connecting\b/i,
  /\bhost key\b.*\b(?:yes\/no|fingerprint)\b/i,
  /\badd this host\b/i
]

const PASSPHRASE_QUOTED_PATTERN = /^enter passphrase for key\s+['"](.+?)['"]\s*:?$/i
const PASSPHRASE_PLAIN_PATTERN = /^enter passphrase for key\s+(.+?)\s*:?$/i
const PASSWORD_TARGET_PATTERN = /^(.+?)'s password\s*:?$/i
const PASSWORD_GENERIC_PATTERN = /\bpassword\s*:?\s*$/i
const PRESENCE_NOTICE_PATTERN = /^confirm user presence for key\b/i

/** POSIX sh `exec ... "$@"` avoids shell expansion; Windows batch hops would expose server-controlled prompts to cmd.exe parsing. */
export function supportsSystemSshAskpass(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32'
}

/** The user's own helper, only when they force it as OpenSSH defines: many desktops export SSH_ASKPASS alone. */
export function findForcedUserAskpass(env: NodeJS.ProcessEnv = process.env): string | null {
  const isForced = /^(?:force|prefer)$/i.test(env.SSH_ASKPASS_REQUIRE ?? '')
  return (isForced && env.SSH_ASKPASS) || null
}

/** Route OpenSSH askpass prompts: refuse host-key confirms, pass presence notices, and classify secrets. */
export function classifySystemSshAskpassPrompt(
  prompt: string,
  promptType: string,
  fallbackHostDetail: string
): SystemSshAskpassClassification {
  const normalizedType = promptType.trim().toLowerCase()
  const trimmed = prompt.trim()

  if (normalizedType === 'confirm' || HOST_KEY_CONFIRM_PATTERNS.some((re) => re.test(trimmed))) {
    return { action: 'refuse' }
  }
  if (normalizedType === 'none' || PRESENCE_NOTICE_PATTERN.test(trimmed)) {
    return { action: 'notify-presence' }
  }

  const passphraseMatch =
    PASSPHRASE_QUOTED_PATTERN.exec(trimmed) ?? PASSPHRASE_PLAIN_PATTERN.exec(trimmed)
  if (passphraseMatch?.[1]) {
    return { action: 'prompt', kind: 'passphrase', detail: passphraseMatch[1].trim(), echo: false }
  }

  const passwordMatch = PASSWORD_TARGET_PATTERN.exec(trimmed)
  if (passwordMatch?.[1]) {
    return { action: 'prompt', kind: 'password', detail: passwordMatch[1].trim(), echo: false }
  }
  if (PASSWORD_GENERIC_PATTERN.test(trimmed) && !/\bpin\b/i.test(trimmed)) {
    return { action: 'prompt', kind: 'password', detail: fallbackHostDetail, echo: false }
  }

  return {
    action: 'prompt',
    kind: 'keyboard-interactive',
    detail: trimmed || fallbackHostDetail,
    echo: false
  }
}

export const ASKPASS_CLIENT_SCRIPT = `'use strict'
const net = require('node:net')
const port = Number(process.env.ORCA_SSH_ASKPASS_PORT || '')
const token = process.env.ORCA_SSH_ASKPASS_TOKEN || ''
if (!Number.isInteger(port) || port <= 0 || !token) process.exit(1)
const prompt = process.argv.slice(2).join(' ')
const promptType = process.env.SSH_ASKPASS_PROMPT || ''
process.stdout.on('error', () => process.exit(1))
const socket = net.createConnection({ host: '127.0.0.1', port })
let buffer = ''
let done = false
const fail = () => {
  if (done) return
  done = true
  socket.destroy()
  process.exit(1)
}
socket.setTimeout(${ASKPASS_CLIENT_TIMEOUT_MS}, fail)
socket.on('error', fail)
socket.on('connect', () => {
  socket.write(JSON.stringify({ token, prompt, promptType }) + '\\n')
})
socket.on('data', (chunk) => {
  buffer += chunk.toString('utf8')
  if (buffer.length > ${MAX_ASKPASS_REQUEST_BYTES}) return fail()
  const idx = buffer.indexOf('\\n')
  if (idx === -1) return
  done = true
  socket.end()
  try {
    const reply = JSON.parse(buffer.slice(0, idx))
    if (reply && reply.ok === true && typeof reply.value === 'string') {
      process.stdout.write(reply.value + '\\n', () => process.exit(0))
      return
    }
  } catch {}
  process.exit(1)
})
socket.on('close', fail)
`

const POSIX_ASKPASS_WRAPPER = [
  '#!/bin/sh',
  'unset BUN_BE_BUN BUN_OPTIONS NODE_OPTIONS',
  'ELECTRON_RUN_AS_NODE=1 exec "$ORCA_SSH_ASKPASS_EXEC" "$ORCA_SSH_ASKPASS_SCRIPT" "$@"',
  ''
].join('\n')

/** Asks Orca first, so host-key confirmations stay refused, then lets the user's helper answer. */
const POSIX_USER_ASKPASS_WRAPPER = [
  '#!/bin/sh',
  '(',
  '  unset BUN_BE_BUN BUN_OPTIONS NODE_OPTIONS',
  '  ELECTRON_RUN_AS_NODE=1 exec "$ORCA_SSH_ASKPASS_EXEC" "$ORCA_SSH_ASKPASS_SCRIPT" "$@"',
  ') >/dev/null || exit 1',
  'export SSH_ASKPASS="$ORCA_SSH_USER_ASKPASS"',
  'exec "$SSH_ASKPASS" "$@"',
  ''
].join('\n')

export function selectAskpassWrapper(userAskpass: string | null): string {
  return userAskpass ? POSIX_USER_ASKPASS_WRAPPER : POSIX_ASKPASS_WRAPPER
}
