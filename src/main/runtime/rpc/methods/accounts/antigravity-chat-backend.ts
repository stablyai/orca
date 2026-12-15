import { isAbsolute } from 'node:path'
import type {
  AntigravityAccountState,
  AntigravityAccountTarget
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  forgetAntigravityHostAcpChecks,
  isAntigravityHostAccountHome,
  readyAntigravityHostAcpVersion
} from '../../../../antigravity/antigravity-host-acp'
import { isAntigravityAgyOrcaAccountHome } from '../../../../antigravity/antigravity-agy-orca-home'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../../../agent-session/launch/structured-agent-launch-support'
import { structuredAgentEnvironmentIdentity } from '../../../agent-session/environment/structured-agent-shell-environment'
import { acpHostBackendInput } from '../../../../acp/launch/acp-launch-command'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../antigravity/antigravity-acp-launch-spec'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  antigravityAgyLoginGeneration,
  antigravityAgySignIn,
  lastAntigravityAgySignIn,
  savedChatAuthIsPersonal,
  savedChatAuthUsesAgyLogin
} from '../../../../antigravity/antigravity-chat-route'
import { antigravityChatSignIn } from '../../../../antigravity/antigravity-chat-account'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { antigravityUsesFileStoreAsync } from '../../../../antigravity/native-file-credentials'
import { envSelectsAgyAdcAuth } from '../../../../antigravity/antigravity-chat-credential'
import { AGY_HOST_SELECTION } from '../../../../antigravity/agy-account-selection'
import { retireAgySharedServers } from '../../../../antigravity/agy-direct-login-revision'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../../wsl/discovery/wsl-default-distro'

const LAUNCH_HOME_WAIT_MS = 1_000
const BACKGROUND_SIGN_IN_DEDUPE_MS = 5_000

let inFlightSignInRead: Promise<void> | null = null
let lastSettledKey = ''
let lastSettledAt = 0
// Environments answered from the cache since the last background refresh compared them.
const servedEnvIdentities = new Set<string>()

const readCachedHostEnv = (settings: LaunchEnvironmentSettings) =>
  resolveHostStructuredAgentLaunchEnvironment('antigravity', settings, true)

/** The host launch environment as last captured, without waiting on a login shell; a background
 *  refresh tells open surfaces to read again when a newer capture differs from what was served. */
export async function cachedHostLaunchEnv(
  runtime: OrcaRuntimeService
): Promise<Record<string, string>> {
  const env = await readCachedHostEnv(runtime.requireStore().getSettings())
  servedEnvIdentities.add(structuredAgentEnvironmentIdentity(env))
  readAgySignInInBackground(runtime)
  return env
}

function bumpChatSignInInvalidation(): void {
  const current = antigravityChatSignIn.get().value
  antigravityChatSignIn.set({ ...current, invalidation: (current.invalidation ?? 0) + 1 })
}

/** Refreshes the host launch environment and, for Google-account chats, reads agy's sign-in. */
async function hostChatRoute(runtime: OrcaRuntimeService): Promise<void> {
  const settings = runtime.requireStore().getSettings()
  const freshEnv = await resolveHostStructuredAgentLaunchEnvironment('antigravity', settings)
  // Compared through the same cached read callers use, so an unchanged capture never re-reads.
  const current = structuredAgentEnvironmentIdentity(await readCachedHostEnv(settings))
  const envChanged = [...servedEnvIdentities].some((served) => served !== current)
  servedEnvIdentities.clear()
  if (envChanged) {
    bumpChatSignInInvalidation()
  }
  if (!savedChatAuthUsesAgyLogin(settings.antigravityChatAuth)) {
    return
  }
  const input = await acpHostBackendInput(
    ANTIGRAVITY_LAUNCH_SPEC,
    freshEnv,
    getProfileUserDataPath(),
    settings,
    { startsProgram: true }
  )
  const revisionBefore = antigravityChatSignIn.get().revision
  const signInBefore = lastAntigravityAgySignIn()
  if (input) {
    await antigravityAgySignIn(input)
  }
  // An answer the shown auth doesn't carry (agy missing, unknown) still updates the rows.
  if (
    lastAntigravityAgySignIn() !== signInBefore &&
    antigravityChatSignIn.get().revision === revisionBefore
  ) {
    bumpChatSignInInvalidation()
  }
}

function backgroundReadKey(runtime: OrcaRuntimeService): string | null {
  try {
    const settings = runtime.requireStore().getSettings()
    const usesAgyLogin = savedChatAuthUsesAgyLogin(settings.antigravityChatAuth)
    return `${antigravityAgyLoginGeneration()}:${usesAgyLogin ? 1 : 0}`
  } catch {
    return null
  }
}

/** Single-flight background refresh of host launch env and agy sign-in so concurrent account reads
 *  never fan out into parallel keyring or `agy acp` probes. */
export function readAgySignInInBackground(runtime: OrcaRuntimeService): void {
  const key = backgroundReadKey(runtime)
  if (inFlightSignInRead !== null || key === null) {
    return
  }
  if (lastSettledKey === key && Date.now() - lastSettledAt < BACKGROUND_SIGN_IN_DEDUPE_MS) {
    return
  }
  const run = hostChatRoute(runtime)
    .then(() => {
      lastSettledKey = key
      lastSettledAt = Date.now()
    })
    .catch((error: unknown) => {
      console.warn("[antigravity] agy's sign-in couldn't be read:", error)
    })
    .finally(() => {
      inFlightSignInRead = null
      // A login or chat auth change during the read asks again under the new one.
      if (backgroundReadKey(runtime) !== key) {
        readAgySignInInBackground(runtime)
      }
    })
  inFlightSignInRead = run
}

/** The HOME new host agy chats launch with, when it shares the login an account switch changes;
 *  a login shell or the agent's settings can set one other than Orca's own. Unknown after
 *  LAUNCH_HOME_WAIT_MS, or when unreadable. */
export type AgyLaunchSettingsRuntime = {
  requireStore: () => { getSettings: () => LaunchEnvironmentSettings }
}

export function sharedAgyLaunchHome(
  runtime: AgyLaunchSettingsRuntime
): Promise<string | undefined> {
  const read = async (): Promise<string | undefined> => {
    // agy's login is in the system keyring, which every HOME shares, unless it keeps a file per HOME.
    if (process.platform === 'win32' || (await antigravityUsesFileStoreAsync(process.env))) {
      return undefined
    }
    const settings = runtime.requireStore().getSettings()
    const env = await resolveHostStructuredAgentLaunchEnvironment('antigravity', settings)
    // The launch environment can keep a file per HOME even where Orca's own uses the keyring.
    return (await antigravityUsesFileStoreAsync(env)) ? undefined : (env.HOME ?? env.USERPROFILE)
  }
  return withTimeout(
    read().catch(() => undefined),
    LAUNCH_HOME_WAIT_MS,
    undefined
  )
}

/** Adds whether new chats on this host run on agy, and so on the account these rows switch. */
export async function withAntigravityChatBackend(
  runtime: OrcaRuntimeService,
  target: AntigravityAccountTarget,
  state: AntigravityAccountState
): Promise<AntigravityAccountState> {
  // Chats never run in WSL; attach the concrete distro so "WSL default" callers invalidate only it.
  if (target.runtime !== 'host') {
    const trimmed = target.wslDistro?.trim()
    const resolved =
      trimmed || (await resolveWslDefaultDistro().catch(() => UNRESOLVED_WSL_DEFAULT))
    return typeof resolved === 'string' && resolved
      ? { ...state, resolvedWslDistro: resolved }
      : state
  }
  let settings: ReturnType<ReturnType<OrcaRuntimeService['requireStore']>['getSettings']>
  try {
    settings = runtime.requireStore().getSettings()
  } catch {
    return state
  }
  const env = await cachedHostLaunchEnv(runtime).catch(() => null)
  // A stalled PATH directory must not hold the read; past the wait, agyInstalled is left unsaid.
  const input = env
    ? await withTimeout(
        acpHostBackendInput(ANTIGRAVITY_LAUNCH_SPEC, env, getProfileUserDataPath(), settings).catch(
          () => null
        ),
        LAUNCH_HOME_WAIT_MS,
        null
      )
    : null
  const installed = input ? { agyInstalled: isAbsolute(input.command) } : {}
  const withAdc: AntigravityAccountState =
    env && envSelectsAgyAdcAuth(env) ? { ...state, agyAdcAuth: true } : state
  const orcaHome = !savedChatAuthIsPersonal(settings.antigravityChatAuth)
  readAgySignInInBackground(runtime)
  if (orcaHome) {
    return {
      ...withAdc,
      ...installed,
      chatUsesAgy: false,
      chatAgySignedOut: false,
      chatKeyOnAgy: true
    }
  }
  const cachedSignIn = lastAntigravityAgySignIn()
  if (cachedSignIn === null) {
    return { ...withAdc, ...installed }
  }
  const version = cachedSignIn === 'signedIn' ? readyAntigravityHostAcpVersion() : null
  return {
    ...withAdc,
    ...installed,
    chatUsesAgy: cachedSignIn === 'signedIn',
    chatAgySignedOut: cachedSignIn === 'signedOut',
    ...(version ? { chatAgyVersion: version } : {})
  }
}

/** A running `agy acp` may keep the login it started with, so idle chats on agy stop and resume on
 *  the newly selected account at their next send; busy ones keep their turn (#43375). */
export function restartIdleAgyChats(target: AntigravityAccountTarget): void {
  if (target.runtime !== 'host') {
    return
  }
  // The cached answer vouched for the previous login.
  forgetAntigravityHostAcpChecks()
  // Retire pooled agy-login shared servers so idle ones stop immediately instead of lingering 60s
  // and reopened chats never land on an old-login process.
  retireAgySharedServers('all')
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  for (const id of host.loadedSessionIds()) {
    const home =
      host.sessionAgent(id) === 'antigravity' ? host.childAccountHome(id, true) : undefined
    // Orca's homes use agy's Google login too (Enterprise, the retired server's chats).
    if (home && (isAntigravityHostAccountHome(home) || isAntigravityAgyOrcaAccountHome(home))) {
      void host.releaseIdleSession(id, true).catch((error: unknown) => {
        console.warn('[antigravity] an idle chat kept the previous account:', error)
      })
    }
  }
}

/** Retires pooled shared servers and idle chats still pinned to a removed host account without
 *  disturbing chats or servers already running on the selected account. */
export function evictRemovedAgyAccount<T>(
  target: AntigravityAccountTarget,
  accountId: string,
  state: T
): T {
  if (target.runtime !== 'host') {
    return state
  }
  AGY_HOST_SELECTION.noteRemoved(accountId)
  retireAgySharedServers({ accountKey: accountId })
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return state
  }
  for (const id of host.loadedSessionIds()) {
    if (host.reads.childAccountKey(id) === accountId && host.sessionAgent(id) === 'antigravity') {
      void host.releaseIdleSession(id, true, accountId).catch((error: unknown) => {
        console.warn('[antigravity] an idle chat kept the removed account:', error)
      })
    }
  }
  return state
}

/** Retires live Antigravity auth state and stops idle chats as resting evictions; busy chats finish
 *  their in-flight turn and relaunch under the new key or auth method on their next send. */
export async function releaseIdleAntigravityChats(reason: string): Promise<void> {
  retireAgySharedServers('auth')
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const ids = host.loadedSessionIds().filter((id) => host.sessionAgent(id) === 'antigravity')
  await Promise.allSettled(
    ids.map((id) =>
      host.releaseIdleSession(id, true).catch((error: unknown) => {
        console.warn(`[antigravity] an idle chat kept the previous ${reason}:`, error)
      })
    )
  )
}
