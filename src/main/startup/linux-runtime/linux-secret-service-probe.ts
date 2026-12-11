import { runProcessSync } from '@orca/process-host'
import type { SecretServiceCollectionState } from './linux-keyring-backend-selection'

/** Read Locked, and open a password-less collection, without prompting in a killable child: synchronous safeStorage can hang 76s with no prompter (STA-5765). Missing gdbus/service/alias or timeout yields unavailable, preserving Chromium choice. */

const PROBE_TIMEOUT_MS = 1_500
/** gdbus takes seconds; keep it under our own kill so gdbus reports the error itself. */
const DBUS_CALL_TIMEOUT_SECONDS = '1'

export function probeSecretServiceCollection(): SecretServiceCollectionState {
  // Single Unlock call handles all three states without prompting: already unlocked or password-less
  // locked (Omarchy default) returns prompt "/"; passphrase-locked returns a prompt object without
  // calling Prompt(); missing service/alias/gdbus or timeout returns null.
  const stdout = callSecretService([
    '--object-path',
    '/org/freedesktop/secrets',
    '--method',
    'org.freedesktop.Secret.Service.Unlock',
    "['/org/freedesktop/secrets/aliases/default']"
  ])
  if (stdout === null) {
    return 'unavailable'
  }
  if (/^\(\[objectpath '[^']+'\], objectpath '\/'\)\s*$/.test(stdout)) {
    return 'unlocked'
  }
  if (/^\(\[\], objectpath '\/[^']+'\)\s*$/.test(stdout)) {
    return 'locked'
  }
  return 'unavailable'
}

function callSecretService(args: string[]): string | null {
  // Linux-only PATH lookup avoids Windows cwd-based executable resolution.
  let result: { code: number | null; stdout: string; timedOut: boolean }
  try {
    result = runProcessSync({
      program: 'gdbus',
      args: [
        'call',
        '--session',
        '--timeout',
        DBUS_CALL_TIMEOUT_SECONDS,
        '--dest',
        'org.freedesktop.secrets',
        ...args
      ],
      timeoutMs: PROBE_TIMEOUT_MS,
      maxOutputBytes: 4_096
    })
  } catch {
    return null
  }
  return result.timedOut || result.code !== 0 ? null : result.stdout
}
