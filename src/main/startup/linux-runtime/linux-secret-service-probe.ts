import { runProcess, runProcessSync } from '@orca/process-host'
import type { SecretServiceCollectionState } from './linux-keyring-backend-selection'

/** Read Locked, and open a password-less collection, without prompting in a killable child: synchronous safeStorage can hang 76s with no prompter (STA-5765). Missing gdbus/service/alias or timeout yields unavailable, preserving Chromium choice. */

const PROBE_TIMEOUT_MS = 1_500
/** gdbus takes seconds; keep it under our own kill so gdbus reports the error itself. */
const DBUS_CALL_TIMEOUT_SECONDS = '1'

const READ_LOCKED = secretServiceCall([
  '--object-path',
  '/org/freedesktop/secrets/aliases/default',
  '--method',
  'org.freedesktop.DBus.Properties.Get',
  'org.freedesktop.Secret.Collection',
  'Locked'
])

// Why: a password-less keyring (Omarchy's default) reports Locked until a client asks to open it.
// Unlock answers prompt "/" only when it opened the collection without asking; otherwise it
// returns a prompt object, which shows nothing until someone calls Prompt(), so this never blocks.
const UNLOCK_WITHOUT_PROMPT = secretServiceCall([
  '--object-path',
  '/org/freedesktop/secrets',
  '--method',
  'org.freedesktop.Secret.Service.Unlock',
  "['/org/freedesktop/secrets/aliases/default']"
])

export function probeSecretServiceCollection(): SecretServiceCollectionState {
  const state = lockedState(callSync(READ_LOCKED))
  return state === 'locked' ? unlockedState(callSync(UNLOCK_WITHOUT_PROMPT)) : state
}

/** The same probe off the main thread, for callers that run once the app is up. */
export async function probeSecretServiceCollectionAsync(): Promise<SecretServiceCollectionState> {
  const state = lockedState(await callAsync(READ_LOCKED))
  return state === 'locked' ? unlockedState(await callAsync(UNLOCK_WITHOUT_PROMPT)) : state
}

function lockedState(stdout: string | null): SecretServiceCollectionState {
  // gdbus prints the variant-wrapped property: "(<true>,)" or "(<false>,)".
  if (stdout?.includes('<false>')) {
    return 'unlocked'
  }
  return stdout?.includes('<true>') ? 'locked' : 'unavailable'
}

function unlockedState(stdout: string | null): SecretServiceCollectionState {
  // gdbus prints "([objectpath '/org/freedesktop/secrets/aliases/default'], objectpath '/')" when
  // it opened, and "([], objectpath '/org/freedesktop/secrets/prompt/u1')" when it needs a prompt.
  return stdout !== null && /^\(\[objectpath '[^']+'\], objectpath '\/'\)\s*$/.test(stdout)
    ? 'unlocked'
    : 'locked'
}

type SecretServiceCall = ReturnType<typeof secretServiceCall>

function secretServiceCall(args: string[]) {
  return {
    // Linux-only PATH lookup avoids Windows cwd-based executable resolution.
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
  }
}

type CallResult = { code: number | null; stdout: string; timedOut: boolean }

function answer(result: CallResult): string | null {
  return result.timedOut || result.code !== 0 ? null : result.stdout
}

function callSync(call: SecretServiceCall): string | null {
  try {
    return answer(runProcessSync(call))
  } catch {
    return null
  }
}

function callAsync(call: SecretServiceCall): Promise<string | null> {
  return runProcess(call).then(answer, () => null)
}
