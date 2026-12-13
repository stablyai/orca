// Where new Antigravity chats run on this host. agy runs every chat; the saved sign-in method alone
// picks its home, so a chat start, its model list and Install never disagree and never wait on a
// check of agy. agy's sign-in is checked only to say so.

import { isAbsolute } from 'node:path'
import type { AcpHostBackendInput } from '../acp/launch/acp-launch-contract'
import {
  resolveProviderChildEnv,
  type ProviderProcessLaunch
} from '../provider-process/provider-process-launch'
import { AntigravityChatAuthConfigSchema } from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { assertAntigravityChatAuthPublished } from './antigravity-chat-auth-publication'
import { checkAntigravityHostAcp, forgetAntigravityHostAcpChecks } from './antigravity-host-acp'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { agyCredentialPresenceWithSlot } from './agy-credential-presence'
import { agyKeychainUnifiedLogin } from './agy-unified-session'
import {
  agyAuthEnvironmentFingerprint,
  agyAuthProbeConfigFingerprint,
  agyHomeCanAuthWithoutGoogleLogin
} from './agy-non-google-auth'
import { antigravityChatSignIn } from './antigravity-chat-account'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'

export type AntigravityAgySignIn = 'signedIn' | 'signedOut' | 'unknown' | 'notInstalled'

/** Whether new chats run on agy's own home and login: only the Google account method. Every other
 *  choice, a malformed one, or one still being saved runs on Orca's home, whose settings.json
 *  names the method agy then uses. */
function savedChatAuthMethod(value: unknown): string | null {
  try {
    assertAntigravityChatAuthPublished(value)
  } catch {
    return null
  }
  const parsed = AntigravityChatAuthConfigSchema.safeParse(
    value === undefined ? { method: 'oauth-personal' } : value
  )
  return parsed.success ? parsed.data.method : null
}

export const savedChatAuthIsPersonal = (value: unknown): boolean =>
  savedChatAuthMethod(value) === 'oauth-personal'

export const savedChatAuthUsesGeminiApiKey = (value: unknown): boolean =>
  savedChatAuthMethod(value) === 'gemini-api-key'

/** Google sign-in, personal or Enterprise: chats use agy's own login, wherever they run. */
export function savedChatAuthUsesAgyLogin(value: unknown): boolean {
  const method = savedChatAuthMethod(value)
  return method === 'oauth-personal' || method === 'oauth-business'
}

/** Non-Google methods agy can apply in-memory via ACP `authenticate` on an existing `~/.gemini` chat. */
export function savedChatAuthOverridesAgyHost(
  value: unknown
): value is
  | { method: 'gemini-api-key' }
  | { method: 'agent-platform'; gcpProject?: string; gcpLocation?: string } {
  const method = savedChatAuthMethod(value)
  return method === 'gemini-api-key' || method === 'agent-platform'
}

const LIVE_SIGN_IN_PROOF_MS = 5 * 60_000

type AntigravityAgyAuthContext = {
  method: 'oauth-personal' | 'oauth-business'
  envFingerprint: string
  configFingerprint: Promise<string> | null
}

type AntigravityAgyObservedLaunch = {
  antigravityChatAuth?: unknown
  authSnapshot?: Promise<string>
} & Partial<Pick<ProviderProcessLaunch, 'env' | 'envToDelete'>>

let lastAgySignIn: AntigravityAgySignIn | null = null
// Whether agy's login is its unified keychain one; null until read for the current login.
let lastAgyUnified: boolean | null = null
let agyLoginGeneration = 0
let provenSignedInUntil = 0
let provenSignedInContext: AntigravityAgyAuthContext | null = null

export function captureAntigravityAgyAuthSnapshot(
  launch?: AntigravityAgyObservedLaunch
): Promise<string> | undefined {
  if (!savedChatAuthIsPersonal(launch?.antigravityChatAuth)) {
    return undefined
  }
  const childEnv = resolveProviderChildEnv(launch ?? {}, process.env)
  return agyAuthProbeConfigFingerprint(antigravityUserHome(childEnv), childEnv)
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

/** agy's login changed (a sign-in, an account switch): checks already under way are stale. */
export function noteAgyLoginChanged(): void {
  agyLoginGeneration += 1
  provenSignedInUntil = 0
  provenSignedInContext = null
  // The old login's answer no longer holds; the next check gives the new one.
  lastAgySignIn = null
  lastAgyUnified = null
}

/** A Google-login session failed with `notSignedIn`, so an earlier live-session proof no longer stands. */
export function clearAntigravityAgySignedInProof(): void {
  provenSignedInUntil = 0
  provenSignedInContext = null
  forgetAntigravityHostAcpChecks()
}

/** A Google-login Antigravity session or catalog probe proved agy is signed in: clear stale
 *  signed-out state, cached signed-out probes, and catalog refusals so open chats update. */
export function noteAntigravityAgySignedIn(
  launch?: AntigravityAgyObservedLaunch,
  options: { now?: () => number; publish?: boolean } = {}
): void {
  const { now = Date.now, publish = true } = options
  agyLoginGeneration += 1
  provenSignedInContext = agyAuthContext(launch?.antigravityChatAuth, launch)
  provenSignedInUntil = provenSignedInContext ? now() + LIVE_SIGN_IN_PROOF_MS : 0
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
    shown.flow !== null &&
    (shown.flow.phase === 'failed' ||
      shown.flow.phase === 'expired' ||
      shown.flow.phase === 'cancelled')
  if (shown.auth !== 'signedIn' || settledFailure) {
    antigravityChatSignIn.set({
      ...shown,
      auth: 'signedIn',
      flow: settledFailure ? null : shown.flow
    })
  }
}
let lastRunsInOrcaHome = false

/** Whether the latest new-chat answer runs chats in a home Orca owns, which loads skill folders but
 *  not `~/.gemini`'s plugins; false before any. */
export function lastAntigravityChatRunsInOrcaHome(): boolean {
  return lastRunsInOrcaHome
}

/** Where new chats run on this host for the saved method: agy's own home (true) or Orca's. */
export function antigravityChatRunsOnAgyHome(savedAuth: unknown): boolean {
  const personal = savedChatAuthIsPersonal(savedAuth)
  lastRunsInOrcaHome = !personal
  return personal
}
let agyOrcaHomeRevision = 0
const agyOrcaHomeListeners = new Set<() => void>()
const chatAuthChangeListeners = new Set<() => void>()

/** Changes whenever a saved key changes, which decides whether key chats and their listings run. */
export function antigravityAgyOrcaHomeRevision(): number {
  return agyOrcaHomeRevision
}

export function onAntigravityAgyOrcaHomeChanged(listener: () => void): () => void {
  agyOrcaHomeListeners.add(listener)
  return () => agyOrcaHomeListeners.delete(listener)
}

/** Fires when `antigravityChatAuth` is saved to a different method. */
export function onAntigravityChatAuthChanged(listener: () => void): () => void {
  chatAuthChangeListeners.add(listener)
  return () => chatAuthChangeListeners.delete(listener)
}

export function notifyAntigravityChatAuthChanged(): void {
  provenSignedInUntil = 0
  provenSignedInContext = null
  chatAuthChangeListeners.forEach((listener) => listener())
}

/** A saved Gemini API key was added or removed. */
export function onAntigravityChatApiKeyChanged(): void {
  agyOrcaHomeRevision += 1
  agyOrcaHomeListeners.forEach((listener) => listener())
}

/** Whether agy on its own home is definitely signed out, as the latest check (a chat start, an
 *  install surface, Accounts) found; null before any. Reads only that answer. */
export function lastAntigravityAgySignedOut(): boolean | null {
  return lastAgySignIn === null ? null : lastAgySignIn === 'signedOut'
}

/** agy's own sign-in for Google-account chats. Without a login to find, only whether agy can serve
 *  chats is asked, once per binary: on a locked-keyring host a session request raises the keyring
 *  prompt, which agy itself asks for when a chat starts. A gateway serves agy's own home without a
 *  login, so there a session request answers. */
export async function antigravityAgySignIn(
  input: AcpHostBackendInput,
  now: () => number = Date.now
): Promise<AntigravityAgySignIn> {
  const generation = agyLoginGeneration
  const context = agyAuthContext(input.settings.antigravityChatAuth, input)
  if (await hasLiveSignInProof(input.command, context, now)) {
    return 'signedIn'
  }
  const { answer, unified } = await readAgySignIn(input)
  // A login or live-session proof since this check began supersedes this answer.
  if (generation !== agyLoginGeneration) {
    return (await hasLiveSignInProof(input.command, context, now)) ? 'signedIn' : 'unknown'
  }
  lastAgySignIn = answer
  lastAgyUnified = unified
  // Every surface showing agy's sign-in reads it from here, and re-reads when it changes.
  const auth = answer === 'signedIn' || answer === 'signedOut' ? answer : null
  const shown = antigravityChatSignIn.get().value
  if (auth && shown.auth !== auth) {
    antigravityChatSignIn.set({ ...shown, auth })
  }
  return answer
}

/** Whether agy on its own home signs in from the unified keychain login Orca can't read: the
 *  latest answer, read once per login where a live-session proof stood in for the sign-in check.
 *  Null when the keychain didn't answer. */
export async function antigravityAgyUnifiedLogin(
  input: Pick<AcpHostBackendInput, 'env' | 'envToDelete'>
): Promise<boolean | null> {
  if (lastAgyUnified !== null) {
    return lastAgyUnified
  }
  const generation = agyLoginGeneration
  const childEnv = resolveProviderChildEnv(input, process.env)
  const login = await agyKeychainUnifiedLogin(antigravityUserHome(childEnv), childEnv)
  const unified = login === 'unknown' ? null : login === 'active'
  if (generation === agyLoginGeneration) {
    lastAgyUnified = unified
  }
  return unified
}

async function readAgySignIn(
  input: AcpHostBackendInput
): Promise<{ answer: AntigravityAgySignIn; unified: boolean | null }> {
  if (!isAbsolute(input.command)) {
    return { answer: 'notInstalled', unified: null }
  }
  const childEnv = resolveProviderChildEnv(input, process.env)
  const homePath = antigravityUserHome(childEnv)
  const probe = { ...input, homePath }
  const { presence, unified: unifiedLogin } = await agyCredentialPresenceWithSlot(homePath, {
    env: childEnv
  })
  // A locked keychain says nothing about which login agy holds.
  const unified = presence === 'locked' ? null : unifiedLogin
  const personal = savedChatAuthIsPersonal(input.settings.antigravityChatAuth)
  const canAuthWithoutGoogle =
    personal && (await agyHomeCanAuthWithoutGoogleLogin(homePath, childEnv))
  if (presence === 'locked' || (presence === 'absent' && !canAuthWithoutGoogle)) {
    const compatible = await checkAntigravityHostAcp(probe, {
      sessions: false,
      start: input.startsProgram
    })
    return {
      answer: compatible === 'ready' && presence === 'absent' ? 'signedOut' : 'unknown',
      unified
    }
  }
  const answer = await checkAntigravityHostAcp(probe, {
    sessions: true,
    includeUserGatewayConfig: personal
  })
  return {
    answer: answer === 'ready' ? 'signedIn' : answer === 'signedOut' ? 'signedOut' : 'unknown',
    unified
  }
}
