import { credentialFileExists } from '../credentials/credential-file-io'
import { recognizeAgentProcessFromCommandLine } from '../../shared/agent-status/process/agent-process-recognition'
import { envSelectsAgyAdcAuth, envValue } from './antigravity-chat-credential'
import { getAntigravityAccountService, getAntigravityAccountVaultPath } from './native-account-host'
import { AntigravityLaunchRestoreError } from './native-account-login-view'
import { AGY_HOST_SELECTION, type AgyPreparedLogin } from './agy-account-selection'
import {
  AgyForeignCredentialAuthority,
  agyLaunchIsForeign,
  assertHostCredentialAuthority
} from './agy-launch-credential-authority'
import { noteAgyTerminalAuthority } from './agy-terminal-authority'

function deleteEnvKeys(
  env: NodeJS.ProcessEnv,
  keys: readonly string[],
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32') {
    for (const key of keys) {
      delete env[key]
    }
    return
  }
  const drop = new Set(keys.map((key) => key.toUpperCase()))
  for (const existing of Object.keys(env)) {
    if (drop.has(existing.toUpperCase())) {
      delete env[existing]
    }
  }
}

function mergeLaunchEnv(
  args: {
    env?: NodeJS.ProcessEnv
    envIsComplete?: boolean
    envToDelete?: readonly string[]
  },
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = args.envIsComplete ? {} : { ...process.env }
  if (args.env) {
    if (platform === 'win32') {
      // Remove case-variant collisions so a Windows override replaces the inherited key cleanly.
      deleteEnvKeys(env, Object.keys(args.env), platform)
    }
    Object.assign(env, args.env)
  }
  if (args.envToDelete?.length) {
    deleteEnvKeys(env, args.envToDelete, platform)
  }
  return env
}

/** The selected account ('' when none) agy's login was found or put on; undefined when this launch
 *  doesn't select one, null when `quiet` left the login unread. */
export async function prepareAntigravityAccountForLaunch(args: {
  launchAgent?: string
  command?: string
  connectionId?: string | null
  isWsl?: boolean
  env?: NodeJS.ProcessEnv
  envIsComplete?: boolean
  envToDelete?: readonly string[]
  /** False skips a restore that would read a login whose read could raise a keychain dialog. */
  mayPrompt?: boolean
  /** Nobody is waiting on this launch: never read a login only a keychain dialog could name. */
  quiet?: boolean
}): Promise<string | null | undefined> {
  // Client snapshots never select accounts for a relay or a client-selected distro.
  if (args.connectionId || args.isWsl) {
    return undefined
  }
  const paneKey = args.env ? envValue(args.env, 'ORCA_PANE_KEY') : undefined
  const agent =
    args.launchAgent ??
    (args.command ? recognizeAgentProcessFromCommandLine(args.command)?.agent : null)
  if (!paneKey && agent !== 'antigravity') {
    return undefined
  }
  const env = mergeLaunchEnv(args)
  const notePane = (): void => {
    if (paneKey) {
      noteAgyTerminalAuthority(paneKey, env, args.envToDelete)
    }
  }
  // Any host terminal may run agy later, typed in its shell: a switch reads who its login is.
  // agy with AGY_ADC_AUTH uses gcloud credentials and ignores the host Google login.
  if (agent !== 'antigravity' || envSelectsAgyAdcAuth(env)) {
    notePane()
    return undefined
  }
  const path = getAntigravityAccountVaultPath()
  if (!(await credentialFileExists(path))) {
    notePane()
    return ''
  }
  const service = await getAntigravityAccountService({ runtime: 'host' })
  if (!(await service.readSelection()).selectedAccountId) {
    notePane()
    return ''
  }
  await assertHostCredentialAuthority(env, { envToDelete: args.envToDelete ?? [] })
  const prepared = await service.prepareForLaunch({
    mayPrompt: args.mayPrompt ?? true,
    quiet: args.quiet === true
  })
  notePane()
  return prepared
}

/** A login no fresh evidence names. */
const UNNAMED_LOGIN = '?'

/** Where a launch left agy's login: on the selected account, else on `holder`, the account fresh
 *  evidence names (null: none), with why it isn't the selected one. */
function agyPreparedLogin(
  selected: string,
  holder: string | null,
  failure: string
): AgyPreparedLogin {
  return holder === selected
    ? { key: selected, target: selected }
    : { key: holder ?? UNNAMED_LOGIN, target: selected, failure }
}

/** Only a failed restore of the host's own login names who holds it; any other failure names
 *  nobody. */
function agyLoginHolderAfter(error: unknown): string | null {
  return error instanceof AntigravityLaunchRestoreError ? error.holder : null
}

/** Where a launch that failed to reach the selected account left agy's login; one on another home
 *  or credential store is foreign: no saved account names it, so it never latches the selection. */
export function agyLoginAfterFailure(
  selected: string,
  error: unknown
): AgyPreparedLogin | { foreign: true } {
  if (error instanceof AgyForeignCredentialAuthority) {
    return { foreign: true }
  }
  const reason = error instanceof Error ? error.message : String(error)
  return agyPreparedLogin(selected, agyLoginHolderAfter(error), reason)
}

/** A chat or listing puts the selected account back when that's safe and raises no keychain
 *  dialog, else starts on agy's current login as before; either way it says which account that is. */
export async function restoreSelectedAntigravityAccount(
  env: Readonly<Record<string, string>>,
  envToDelete?: readonly string[]
): Promise<AgyPreparedLogin | { foreign: true }> {
  const launchEnv = mergeLaunchEnv({ env, envToDelete })
  // Decided first: whether saved accounts name this launch's login at all.
  // agy with AGY_ADC_AUTH uses gcloud credentials and ignores the host Google login.
  if (envSelectsAgyAdcAuth(launchEnv) || (await agyLaunchIsForeign(launchEnv, { envToDelete }))) {
    return { foreign: true }
  }
  const selected = await AGY_HOST_SELECTION.atLaunch()
  let login: AgyPreparedLogin | { foreign: true }
  try {
    const found = await prepareAntigravityAccountForLaunch({
      launchAgent: 'antigravity',
      env: { ...env },
      ...(envToDelete?.length ? { envToDelete } : {}),
      mayPrompt: false
    })
    login = { key: found ?? selected, target: found ?? selected }
  } catch (error) {
    console.warn("[antigravity] chat starts on agy's current login:", error)
    login = agyLoginAfterFailure(selected, error)
  }
  if (!('foreign' in login)) {
    AGY_HOST_SELECTION.prepared(login)
  }
  return login
}

// The last agy Orca started on a previous account may have written its login back as it ran.
AGY_HOST_SELECTION.onOldLoginsGone(() => {
  void prepareAntigravityAccountForLaunch({
    launchAgent: 'antigravity',
    envToDelete: ['AGY_ADC_AUTH'],
    mayPrompt: false,
    quiet: true
  }).then(
    (found) => {
      if (typeof found === 'string') {
        AGY_HOST_SELECTION.prepared({ key: found, target: found })
      }
    },
    (error: unknown) => console.warn("[antigravity] the selected account wasn't put back:", error)
  )
})
