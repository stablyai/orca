import {
  signInSnapshot,
  loginRevision
} from '../../../../antigravity/profiles/agy-launch-selection'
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
import { antigravityLaunchSettingsSignature } from '../../../../antigravity/antigravity-host-acp-version'
import { isAntigravityAgyOrcaAccountHome } from '../../../../antigravity/antigravity-agy-orca-home'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../../../agent-session/launch/structured-agent-launch-support'
import type { AcpHostBackendInput } from '../../../../acp/launch/acp-launch-contract'
import {
  resolveHostAgyLaunch,
  reusableHostAgyInput,
  type ResolvedHostAgyLaunch
} from './agy-host-launch'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  antigravityAgySignIn,
  savedChatAuthIsPersonal,
  savedChatAuthUsesAgyLogin
} from '../../../../antigravity/antigravity-chat-route'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { antigravityUsesFileStoreAsync } from '../../../../antigravity/native-file-credentials'
import { envSelectsAgyAdcAuth } from '../../../../antigravity/antigravity-chat-credential'
import { AGY_HOST_SELECTION } from '../../../../antigravity/agy-account-selection'
import { retireAgySharedServers } from '../../../../antigravity/agy-direct-login-revision'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../../wsl/discovery/wsl-default-distro'

const CHAT_BACKEND_WAIT_MS = 1_500
const LAUNCH_HOME_WAIT_MS = 1_000

/** The agy new chats on this host would run, found where launches look; bare when absent. */
async function hostAgyInput(runtime: OrcaRuntimeService): Promise<AcpHostBackendInput | null> {
  // Someone is looking (a chat or Settings), so agy may be started once to answer.
  return (await resolveHostAgyLaunch(runtime, { startsProgram: true }))?.input ?? null
}

/** Where new chats on this host run, and agy's own sign-in for those on its home. */
async function hostChatRoute(
  runtime: OrcaRuntimeService,
  input?: Awaited<ReturnType<typeof hostAgyInput>>,
  readSelected?: ReturnType<typeof signInSnapshot>
) {
  const settings = runtime.requireStore().getSettings()
  const orcaHome = !savedChatAuthIsPersonal(settings.antigravityChatAuth)
  // Enterprise runs on Orca's home but with agy's login, so its sign-in is read too.
  if (orcaHome && !savedChatAuthUsesAgyLogin(settings.antigravityChatAuth)) {
    return { agy: false as const, orcaHome }
  }
  const agy = input === undefined ? await hostAgyInput(runtime) : input
  const revision = loginRevision()
  const isCurrent = () =>
    Boolean(
      agy &&
      (revision === null || revision === AGY_HOST_SELECTION.selectionRevision()) &&
      antigravityLaunchSettingsSignature(runtime.requireStore().getSettings()) ===
        antigravityLaunchSettingsSignature(agy.settings)
    )
  return {
    agy:
      agy && isCurrent()
        ? await antigravityAgySignIn(agy, undefined, isCurrent, readSelected)
        : ('unknown' as const),
    orcaHome
  }
}

const background = new WeakMap<
  OrcaRuntimeService,
  { revision: number | null; signature: string; read: ReturnType<typeof signInSnapshot> }
>()

/** Asks agy's sign-in for Google-account chats without waiting, so every surface that subscribes
 *  to it (a chat, Settings) gets an answer, not only the one that asked first. */
export function readAgySignInInBackground(runtime: OrcaRuntimeService) {
  const revision = loginRevision()
  const signature = antigravityLaunchSettingsSignature(runtime.requireStore().getSettings())
  const active = background.get(runtime)
  if (revision !== null && active?.revision === revision && active.signature === signature) {
    return active.read
  }
  const entry = { revision, signature, read: signInSnapshot() }
  background.set(runtime, entry)
  void hostChatRoute(runtime, undefined, entry.read)
    .catch((error: unknown) => console.warn("[antigravity] agy's sign-in couldn't be read:", error))
    .finally(() => {
      if (background.get(runtime) === entry) {
        background.delete(runtime)
      }
    })
  return entry.read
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

/** agy in the terminal and on agy's own home starts with the shell's AGY_ADC_AUTH. */
async function agyLaunchUsesAdc(runtime: OrcaRuntimeService): Promise<boolean> {
  const settings = runtime.requireStore().getSettings()
  return envSelectsAgyAdcAuth(
    await resolveHostStructuredAgentLaunchEnvironment('antigravity', settings)
  )
}

/** Adds whether new chats on this host run on agy, and so on the account these rows switch. */
export async function withAntigravityChatBackend(
  runtime: OrcaRuntimeService,
  target: AntigravityAccountTarget,
  state: AntigravityAccountState,
  preResolved?: ResolvedHostAgyLaunch | null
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
  // Found as a launch finds it (PATH, then Google's install folders), on the host, not in WSL.
  const reused = await withTimeout(
    reusableHostAgyInput(runtime, preResolved).catch(() => null),
    CHAT_BACKEND_WAIT_MS,
    null
  )
  const input =
    reused ??
    (await withTimeout(
      hostAgyInput(runtime).catch(() => null),
      CHAT_BACKEND_WAIT_MS,
      null
    ))
  const installed =
    input && !input.commandResolutionError ? { agyInstalled: isAbsolute(input.command) } : {}
  // A cold agy check takes seconds; the rows don't wait for it, and a later refresh shows it.
  const [route, adc] = await Promise.all([
    withTimeout(
      hostChatRoute(runtime, input ?? undefined).catch(() => ({
        agy: 'unknown' as const,
        orcaHome: false
      })),
      CHAT_BACKEND_WAIT_MS,
      null
    ),
    reused?.shellEnv
      ? Promise.resolve(envSelectsAgyAdcAuth(reused.shellEnv))
      : withTimeout(
          agyLaunchUsesAdc(runtime).catch(() => false),
          CHAT_BACKEND_WAIT_MS,
          false
        )
  ])
  const stillCurrent =
    !input ||
    antigravityLaunchSettingsSignature(runtime.requireStore().getSettings()) ===
      antigravityLaunchSettingsSignature(input.settings)
  if (!stillCurrent) {
    return state
  }
  const withAdc: AntigravityAccountState =
    adc && !(state.profileAccounts && state.selectedAccountId)
      ? { ...state, agyAdcAuth: true }
      : state
  if (route === null) {
    return { ...withAdc, ...installed }
  }
  const agy = route.orcaHome ? false : route.agy
  const version = agy === 'signedIn' ? readyAntigravityHostAcpVersion(input ?? undefined) : null
  return {
    ...withAdc,
    ...installed,
    chatUsesAgy: agy === 'signedIn',
    chatAgySignedOut: agy === 'signedOut',
    ...(route.orcaHome ? { chatKeyOnAgy: true } : {}),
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
