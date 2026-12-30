// Where new Antigravity chats run on this host. agy runs every chat; the saved sign-in method alone
// picks its home, so a chat start, its model list and Install never disagree and never wait on a
// check of agy. agy's sign-in is checked only to say so.

import { AGY_HOST_SELECTION } from '../accounts/agy-account-selection'
import { privateChatAccount } from '../profiles/antigravity-profile-session'
import { isAbsolute } from 'node:path'
import type { AcpHostBackendInput } from '../../acp/launch/acp-launch-contract'
import {
  resolveProviderChildEnv,
  type ProviderProcessLaunch
} from '../../provider-process/provider-process-launch'
import {
  emitAntigravityChatAuthChanged,
  publishAntigravitySignInAuth,
  savedChatAuthIsPersonal,
  savedChatAuthMethod,
  savedChatAuthUsesAgyLogin
} from './antigravity-chat-auth-method'

export * from './antigravity-chat-auth-method'
import {
  antigravityHostAcpInvocationKey,
  setActiveAntigravityHostAcpInvocation
} from '../acp/antigravity-host-acp-version'
import {
  checkAntigravityHostAcp,
  forgetAntigravityHostAcpChecks
} from '../acp/antigravity-host-acp'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { agyCredentialPresence } from '../login/agy-credential-presence'
import {
  agyAuthEnvironmentFingerprint,
  agyAuthProbeConfigFingerprint,
  agyHomeCanAuthWithoutGoogleLogin
} from '../login/agy-non-google-auth'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { agentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { hasExplicitTuiLaunchCommand } from '../../../shared/agent-launch/startup/tui-agent-launch-command-override'

export type AntigravityAgySignIn = 'signedIn' | 'signedOut' | 'unknown' | 'notInstalled'

const LIVE_SIGN_IN_PROOF_MS = 5 * 60_000

type AntigravityAgyAuthContext = {
  method: 'oauth-personal' | 'oauth-business'
  invocationKey: string | null
  envFingerprint: string
  configFingerprint: Promise<string> | null
}

type AntigravityAgyObservedLaunch = {
  command?: string
  prefixArgs?: readonly string[]
  defaultEnv?: Readonly<Record<string, string>>
  settings?: { agentDefaultEnv?: { antigravity?: Readonly<Record<string, string>> } }
  antigravityChatAuth?: unknown
  authSnapshot?: Promise<string>
} & Partial<Pick<ProviderProcessLaunch, 'env' | 'envToDelete'>>

const agyInvocationKey = (launch?: AntigravityAgyObservedLaunch): string | null =>
  launch?.command
    ? antigravityHostAcpInvocationKey(
        launch.command,
        launch.prefixArgs,
        launch.defaultEnv ?? launch.settings?.agentDefaultEnv?.antigravity
      )
    : null

const isDifferentInvocation = (observedKey: string | null): boolean =>
  observedKey !== null &&
  latestSignInInvocationKey !== null &&
  observedKey !== latestSignInInvocationKey

let lastAgySignIn: AntigravityAgySignIn | null = null
let agyLoginGeneration = 0,
  agyLoginChangeGen = 0,
  agySignInInvocationSeq = 0,
  activeInvocationSeq = 0,
  lastSwitchedAwaySeq = 0
let latestSignInInvocationKey: string | null = null
let provenSignedInUntil = 0
let provenSignedInContext: AntigravityAgyAuthContext | null = null
const authSnapshotEpoch = new WeakMap<Promise<string>, { seq: number; loginGen: number }>()

export function captureAntigravityAgyAuthSnapshot(
  launch?: AntigravityAgyObservedLaunch
): Promise<string> | undefined {
  if (!savedChatAuthUsesAgyLogin(launch?.antigravityChatAuth)) {
    return undefined
  }
  const childEnv = savedChatAuthIsPersonal(launch?.antigravityChatAuth)
    ? resolveProviderChildEnv(launch ?? {}, process.env)
    : null
  const snapshot = childEnv
    ? agyAuthProbeConfigFingerprint(antigravityUserHome(childEnv), childEnv)
    : Promise.resolve('')
  agySignInInvocationSeq += 1
  authSnapshotEpoch.set(snapshot, { seq: agySignInInvocationSeq, loginGen: agyLoginChangeGen })
  return snapshot
}

function agyAuthContext(
  savedAuth: unknown,
  launch?: AntigravityAgyObservedLaunch
): AntigravityAgyAuthContext | null {
  const method = savedChatAuthMethod(savedAuth)
  if (method !== 'oauth-personal' && method !== 'oauth-business') {
    return null
  }
  const childEnv = resolveProviderChildEnv(launch ?? {}, process.env)
  const personal = method === 'oauth-personal'
  return {
    method,
    invocationKey: agyInvocationKey(launch),
    envFingerprint: personal ? agyAuthEnvironmentFingerprint(childEnv) : '',
    configFingerprint: personal
      ? (launch?.authSnapshot ??
        agyAuthProbeConfigFingerprint(antigravityUserHome(childEnv), childEnv))
      : null
  }
}

async function hasLiveSignInProof(
  command: string,
  context: AntigravityAgyAuthContext | null,
  now: () => number
): Promise<boolean> {
  const proven = provenSignedInContext
  if (
    !isAbsolute(command) ||
    lastAgySignIn !== 'signedIn' ||
    now() >= provenSignedInUntil ||
    proven === null ||
    context === null ||
    proven.method !== context.method ||
    (proven.invocationKey !== null && proven.invocationKey !== context.invocationKey) ||
    proven.envFingerprint !== context.envFingerprint
  ) {
    return false
  }
  if (!proven.configFingerprint || !context.configFingerprint) {
    return proven.configFingerprint === context.configFingerprint
  }
  const [provenConfig, currentConfig] = await Promise.all([
    proven.configFingerprint,
    context.configFingerprint
  ])
  return (
    provenSignedInContext === proven &&
    lastAgySignIn === 'signedIn' &&
    now() < provenSignedInUntil &&
    provenConfig === currentConfig
  )
}

const resetSignInProof = (): void => {
  provenSignedInUntil = 0
  provenSignedInContext = null
}

/** agy's login changed (a sign-in, an account switch): checks already under way are stale. */
export function noteAgyLoginChanged(): void {
  agyLoginGeneration += 1
  agyLoginChangeGen += 1
  latestSignInInvocationKey = null
  setActiveAntigravityHostAcpInvocation()
  resetSignInProof()
  lastAgySignIn = null
}

const isStaleAuthObservation = (
  launch: AntigravityAgyObservedLaunch | undefined,
  observedKey: string | null
): boolean => {
  const epoch = launch?.authSnapshot && authSnapshotEpoch.get(launch.authSnapshot)
  return Boolean(
    epoch &&
    (epoch.loginGen !== agyLoginChangeGen ||
      epoch.seq <= lastSwitchedAwaySeq ||
      (isDifferentInvocation(observedKey) && epoch.seq < activeInvocationSeq))
  )
}

function adoptInvocation(
  launch: AntigravityAgyObservedLaunch | undefined,
  observedKey: string | null,
  epoch: { seq: number; loginGen: number } | undefined,
  clearAuth: boolean
): void {
  const prevActiveSeq = activeInvocationSeq
  const switched = latestSignInInvocationKey !== null && latestSignInInvocationKey !== observedKey
  if (epoch) {
    activeInvocationSeq = Math.max(activeInvocationSeq, epoch.seq)
  } else if (latestSignInInvocationKey !== observedKey) {
    agySignInInvocationSeq += 1
    activeInvocationSeq = agySignInInvocationSeq
  }
  latestSignInInvocationKey = observedKey
  setActiveAntigravityHostAcpInvocation(launch)
  if (switched) {
    lastSwitchedAwaySeq = Math.max(lastSwitchedAwaySeq, prevActiveSeq)
    if (clearAuth) {
      resetSignInProof()
      lastAgySignIn = null
      publishAntigravitySignInAuth('unknown')
    }
  }
}

/** A Google-login session failed with `notSignedIn`, so an earlier live-session proof no longer stands. */
export function clearAntigravityAgySignedInProof(launch?: AntigravityAgyObservedLaunch): void {
  const observedKey = agyInvocationKey(launch)
  const epoch = launch?.authSnapshot && authSnapshotEpoch.get(launch.authSnapshot)
  if (epoch ? isStaleAuthObservation(launch, observedKey) : isDifferentInvocation(observedKey)) {
    return
  }
  if (observedKey !== null && epoch) {
    adoptInvocation(launch, observedKey, epoch, true)
  }
  resetSignInProof()
  forgetAntigravityHostAcpChecks()
}

/** A Google-login Antigravity session or catalog probe proved agy is signed in: clear stale
 *  signed-out state, cached signed-out probes, and catalog refusals so open chats update. */
export function noteAntigravityAgySignedIn(
  launch?: AntigravityAgyObservedLaunch,
  options: { now?: () => number; publish?: boolean } = {}
): void {
  const { now = Date.now, publish = true } = options
  const nextContext = agyAuthContext(launch?.antigravityChatAuth, launch)
  const observedKey = nextContext?.invocationKey ?? null
  if (isStaleAuthObservation(launch, observedKey)) {
    return
  }
  agyLoginGeneration += 1
  provenSignedInContext = nextContext
  provenSignedInUntil = provenSignedInContext ? now() + LIVE_SIGN_IN_PROOF_MS : 0
  if (observedKey !== null) {
    adoptInvocation(
      launch,
      observedKey,
      launch?.authSnapshot ? authSnapshotEpoch.get(launch.authSnapshot) : undefined,
      false
    )
  }
  const shown = antigravityChatSignIn.get().value
  const wasSignedOut = lastAgySignIn === 'signedOut' || shown.auth === 'signedOut'
  lastAgySignIn = 'signedIn'
  if (wasSignedOut) {
    forgetAntigravityHostAcpChecks()
  }
  agentModelCatalogStore.clearAgentUnavailable('antigravity', 'notSignedIn')
  if (!publish) {
    return
  }
  const settledFailure =
    shown.flow !== null && ['failed', 'expired', 'cancelled'].includes(shown.flow.phase)
  if (shown.auth !== 'signedIn' || settledFailure) {
    antigravityChatSignIn.set({
      ...shown,
      auth: 'signedIn',
      flow: settledFailure ? null : shown.flow
    })
  }
}
export function notifyAntigravityChatAuthChanged(): void {
  resetSignInProof()
  emitAntigravityChatAuthChanged()
}
export const lastAntigravityAgySignedOut = (): boolean | null =>
  lastAgySignIn === null ? null : lastAgySignIn === 'signedOut'

/** agy's own sign-in for Google-account chats. Without a login to find, only whether agy can serve
 *  chats is asked, once per binary: on a locked-keyring host a session request raises the keyring
 *  prompt, which agy itself asks for when a chat starts. A gateway serves agy's own home without a
 *  login, so there a session request answers. */
export async function antigravityAgySignIn(
  input: AcpHostBackendInput,
  now: () => number = Date.now,
  isCurrent?: () => boolean
): Promise<AntigravityAgySignIn> {
  const invocationKey = agyInvocationKey(input)
  if (latestSignInInvocationKey !== invocationKey) {
    adoptInvocation(input, invocationKey, undefined, true)
  }
  const invocationSeq = activeInvocationSeq
  const generation = agyLoginGeneration
  const context = agyAuthContext(input.settings.antigravityChatAuth, input)
  const saved =
    isAbsolute(input.command) && savedChatAuthUsesAgyLogin(input.settings.antigravityChatAuth)
      ? await savedSignIn(input)
      : undefined
  if (saved === undefined && (await hasLiveSignInProof(input.command, context, now))) {
    return isCurrent?.() === false ? 'unknown' : 'signedIn'
  }
  const answer = saved ?? (await readAgySignIn(input))
  if (isCurrent?.() === false) {
    return 'unknown'
  }
  if (invocationSeq < activeInvocationSeq || generation !== agyLoginGeneration) {
    return (await hasLiveSignInProof(input.command, context, now)) && isCurrent?.() !== false
      ? 'signedIn'
      : 'unknown'
  }
  lastAgySignIn = answer
  if (answer === 'signedIn' || answer === 'signedOut') {
    publishAntigravitySignInAuth(answer)
  }
  return answer
}

async function savedSignIn(input: AcpHostBackendInput): Promise<AntigravityAgySignIn | undefined> {
  try {
    const account = await privateChatAccount(
      input.env,
      input.envToDelete,
      !savedChatAuthIsPersonal(input.settings.antigravityChatAuth)
    )
    if (!account || 'foreign' in account || !account.key) {
      return
    }
    const present = AGY_HOST_SELECTION.savedLoginPresent(account.key)
    return present === undefined ? 'unknown' : present ? 'signedIn' : 'signedOut'
  } catch {
    return 'unknown'
  }
}

async function readAgySignIn(input: AcpHostBackendInput): Promise<AntigravityAgySignIn> {
  if (!isAbsolute(input.command)) {
    return 'notInstalled'
  }
  const childEnv = resolveProviderChildEnv(input, process.env)
  const homePath = antigravityUserHome(childEnv)
  const probe = { ...input, homePath, defaultEnv: input.settings.agentDefaultEnv?.antigravity }
  const presence = await agyCredentialPresence(homePath, { env: childEnv })
  const personal = savedChatAuthIsPersonal(input.settings.antigravityChatAuth)
  const custom = Boolean(
    input.prefixArgs?.length || hasExplicitTuiLaunchCommand(input.settings, 'antigravity')
  )
  const noGoogleOk = personal && (await agyHomeCanAuthWithoutGoogleLogin(homePath, childEnv))
  if (presence === 'locked' || (presence === 'absent' && !custom && !noGoogleOk)) {
    const ok = await checkAntigravityHostAcp(probe, { sessions: false, start: input.startsProgram })
    return ok === 'ready' && presence === 'absent' ? 'signedOut' : 'unknown'
  }
  const answer = await checkAntigravityHostAcp(probe, {
    sessions: true,
    start: custom ? input.startsProgram : true,
    includeUserGatewayConfig: personal
  })
  return answer === 'ready' ? 'signedIn' : answer === 'signedOut' ? 'signedOut' : 'unknown'
}
