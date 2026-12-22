import { overlayEnvironmentVariables } from '../../shared/shell/launch/environment-overlay'
import { agyProfileRoutingEnabled } from '../../shared/shell/launch/agents/agy-shell-function'
import { UNNAMED_LOGIN } from './agy-login-key'
import { credentialFileExists } from '../credentials/credential-file-io'
import { recognizeAgentProcessFromCommandLine } from '../../shared/agent-status/process/agent-process-recognition'
import type { AntigravityTerminalAccountNotice } from '../../shared/agent-session/lifecycle/agent-session-resume'
import { envSelectsAgyAdcAuth, envValue } from './antigravity-chat-credential'
import { getAntigravityAccountService, getAntigravityAccountVaultPath } from './native-account-host'
import { AntigravityLaunchRestoreError } from './native-account-login-view'
import { AGY_HOST_SELECTION, type AgyPreparedLogin } from './agy-account-selection'
import {
  AgyForeignCredentialAuthority,
  agyLaunchIsForeign,
  assertHostCredentialAuthority
} from './agy-launch-credential-authority'
import { agyTerminalIsForeign, noteAgyTerminalAuthority } from './agy-terminal-authority'
import type { AgyTerminalRoute } from './profiles/agy-terminal-routing'

function deleteEnvKeys(
  env: NodeJS.ProcessEnv,
  keys: readonly string[],
  platform: NodeJS.Platform = process.platform
): void {
  const drop = platform === 'win32' ? new Set(keys.map((key) => key.toUpperCase())) : null
  for (const key of drop ? Object.keys(env) : keys) {
    if (!drop || drop.has(key.toUpperCase())) {
      delete env[key]
    }
  }
}

function mergeLaunchEnv(
  args: Parameters<typeof prepareAntigravityAccountForTerminalLaunch>[0],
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
 *  doesn't select one, null when `quiet` left the login unread or skipped an external saved account. */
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
  /** Skip recording pane authority when the caller already recorded it for this spawn. */
  skipNotePane?: boolean
  /** Skip credential-authority re-check when the caller already verified it for this launch env. */
  authorityVerified?: boolean
}): Promise<string | null | undefined> {
  // Client snapshots never select accounts for a relay or a client-selected distro.
  if (args.connectionId || args.isWsl || agyProfileRoutingEnabled()) {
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
    if (paneKey && !args.skipNotePane) {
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
  if (!args.authorityVerified) {
    await assertHostCredentialAuthority(env, { envToDelete: args.envToDelete ?? [] })
  }
  const prepared = await service.prepareForLaunch({
    mayPrompt: args.mayPrompt ?? true,
    quiet: args.quiet === true
  })
  notePane()
  return prepared
}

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

/** A chat, terminal, or listing puts the selected account back when that's safe and raises no
 *  keychain dialog, else starts on agy's current login; either way it says which account that is. */
export async function restoreSelectedAntigravityAccount(
  env: NodeJS.ProcessEnv,
  envToDelete?: readonly string[],
  options?: {
    envIsComplete?: boolean
    source?: 'chat' | 'terminal'
    skipNotePane?: boolean
    authorityVerified?: boolean
    command?: string
    prefixArgs?: readonly string[]
    explicitCommand?: boolean
  }
): Promise<AgyPreparedLogin | { foreign: true }> {
  if (agyProfileRoutingEnabled()) {
    const { profileAccounts } = await import('./profiles/antigravity-profile-accounts')
    const key = (await profileAccounts().rebuildPointer()).selectedAccountId ?? ''
    return { key, target: key }
  }
  if (!options?.authorityVerified) {
    const launchEnv = mergeLaunchEnv({ env, envIsComplete: options?.envIsComplete, envToDelete })
    // Decided first: whether saved accounts name this launch's login at all.
    // agy with AGY_ADC_AUTH uses gcloud credentials and ignores the host Google login.
    if (
      envSelectsAgyAdcAuth(launchEnv) ||
      (await agyLaunchIsForeign(launchEnv, {
        envToDelete,
        command: options?.command,
        prefixArgs: options?.prefixArgs,
        explicitCommand: options?.explicitCommand
      }))
    ) {
      return { foreign: true }
    }
  }
  const selectedAtStart = AGY_HOST_SELECTION.current()
  let login: AgyPreparedLogin | { foreign: true }
  try {
    const found = await prepareAntigravityAccountForLaunch({
      launchAgent: 'antigravity',
      env: { ...env },
      ...(options?.envIsComplete ? { envIsComplete: true } : {}),
      ...(envToDelete?.length ? { envToDelete } : {}),
      ...(options?.skipNotePane ? { skipNotePane: true } : {}),
      authorityVerified: true,
      mayPrompt: false
    })
    const key = found ?? AGY_HOST_SELECTION.current() ?? ''
    login = { key, target: key }
  } catch (error) {
    console.warn(`[antigravity] ${options?.source ?? 'chat'} starts on agy's current login:`, error)
    login = agyLoginAfterFailure(selectedAtStart ?? AGY_HOST_SELECTION.current() ?? '', error)
  }
  if (!('foreign' in login)) {
    AGY_HOST_SELECTION.prepared(login)
  }
  return login
}

/** Terminal launch path: records pane authority and restores the selected account on a best-effort
 *  basis, matching chats so account state never aborts terminal spawn. */
export async function prepareAntigravityAccountForTerminalLaunch(args: {
  launchAgent?: string
  command?: string
  connectionId?: string | null
  isWsl?: boolean
  env?: NodeJS.ProcessEnv
  envIsComplete?: boolean
  envToDelete?: readonly string[]
  inlineEnv?: NodeJS.ProcessEnv
  resolvedRoute?: AgyTerminalRoute
}): Promise<AgyPreparedLogin | { foreign: true } | undefined> {
  // Client snapshots never select accounts for a relay or a client-selected distro.
  if (args.connectionId || args.isWsl) {
    return undefined
  }
  const paneKey = args.env ? envValue(args.env, 'ORCA_PANE_KEY') : undefined
  const isolated = agyProfileRoutingEnabled()
  const agent =
    args.launchAgent ??
    (args.command ? recognizeAgentProcessFromCommandLine(args.command)?.agent : null)
  const routed = isolated ? args.resolvedRoute !== undefined : agent === 'antigravity'
  if (!paneKey && !routed) {
    return undefined
  }
  const managed = isolated && args.resolvedRoute
  const env = mergeLaunchEnv(args)
  const launchEnv = args.inlineEnv
    ? overlayEnvironmentVariables(env, args.inlineEnv, process.platform)
    : env
  if (paneKey) {
    noteAgyTerminalAuthority(paneKey, managed ? null : launchEnv, args.envToDelete)
  }
  if (managed) {
    return { key: managed.accountId, target: managed.accountId }
  }
  if (!routed) {
    return undefined
  }
  if (envSelectsAgyAdcAuth(launchEnv)) {
    return { foreign: true }
  }
  // Skip waiting on foreign-authority probes and vault selection when no saved vault exists.
  if (!isolated && !(await credentialFileExists(getAntigravityAccountVaultPath()))) {
    return undefined
  }
  if (
    await (paneKey
      ? agyTerminalIsForeign(paneKey)
      : agyLaunchIsForeign(launchEnv, { envToDelete: args.envToDelete }))
  ) {
    return { foreign: true }
  }
  if (isolated) {
    return { key: '', target: '' }
  }
  return restoreSelectedAntigravityAccount(args.env ?? {}, args.envToDelete, {
    envIsComplete: args.envIsComplete,
    source: 'terminal',
    skipNotePane: true,
    authorityVerified: true
  })
}

/** Notice payload when a terminal agy launch fell back to agy's current login. */
export function antigravityTerminalAccountNotice(
  login: AgyPreparedLogin | { foreign: true } | undefined
): AntigravityTerminalAccountNotice | undefined {
  if (!login || 'foreign' in login || login.failure === undefined) {
    return undefined
  }
  const selectedAccount = login.target
    ? (AGY_HOST_SELECTION.label(login.target) ?? undefined)
    : undefined
  const actualAccount =
    login.key && login.key !== UNNAMED_LOGIN
      ? (AGY_HOST_SELECTION.label(login.key) ?? undefined)
      : undefined
  return {
    ...(selectedAccount ? { selectedAccount } : {}),
    ...(actualAccount ? { actualAccount } : {}),
    reason: login.failure
  }
}

/** Runs terminal Antigravity preparation once during spawn assembly and marks local handoff. */
export async function prepareAntigravityAccountForSpawnOptions(args: {
  launchAgent?: string
  command?: string
  connectionId?: string | null
  isWsl?: boolean
  env?: NodeJS.ProcessEnv
  envToDelete?: readonly string[]
  inlineEnv?: NodeJS.ProcessEnv
  resolvedRoute?: AgyTerminalRoute
  isDaemonHostSpawn: boolean
  spawnOptions: { antigravityAccountPrepared?: true }
  onAccountPrepared?: (accountId: string, selectionRevision: number) => void
}): Promise<AntigravityTerminalAccountNotice | undefined> {
  const prepared = await prepareAntigravityAccountForTerminalLaunch(args)
  if (!args.connectionId && !args.isDaemonHostSpawn) {
    args.spawnOptions.antigravityAccountPrepared = true
  }
  if (
    prepared &&
    !('foreign' in prepared) &&
    prepared.key !== UNNAMED_LOGIN &&
    (prepared.key || agyProfileRoutingEnabled())
  ) {
    args.onAccountPrepared?.(prepared.key, AGY_HOST_SELECTION.selectionRevision())
  }
  return antigravityTerminalAccountNotice(prepared)
}

// The last agy Orca started on a previous account may have written its login back as it ran.
AGY_HOST_SELECTION.onOldLoginsGone(() => {
  if (agyProfileRoutingEnabled()) {
    return
  }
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
