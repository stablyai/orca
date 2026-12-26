import type { ProfileLogin } from '../profiles/antigravity-profile-login'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { ANTIGRAVITY_CLOUD_PROJECT_MISSING } from '../../../shared/agent-accounts/antigravity/antigravity-launch-messages'
import {
  durableWriteTempPath,
  writeFileDurableIfCurrent
} from '../../filesystem/durable-file-write'
import type {
  AntigravityChatAuth,
  AntigravityChatSignInIntent,
  AntigravityChatSignInStatus,
  AntigravityChatSignInState
} from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { RevisionedState } from '../../runtime/events/revisioned-state'
import { AcpLaunchGate } from '../../acp/launch/acp-launch-gate'
import { AGY_HOST_SELECTION } from '../accounts/agy-account-selection'
import { ANTIGRAVITY_ACP_HOME } from '../../../shared/agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { errorMessage } from '../../../shared/errors/error-message'
import { resolveAgentPlatformProject } from './antigravity-agent-platform-project'

export const ANTIGRAVITY_LAUNCH_GATE = new AcpLaunchGate('Antigravity', AGY_HOST_SELECTION.started)

/** The message is suitable for display without further translation. */
export class AntigravitySignInSentence extends Error {}

type AntigravityOwnedSignIn = Omit<AntigravityChatSignInState, 'flowId'> & {
  flowId: string
  owner: string
}

/** agy's sign-in as Orca last saw it, and the one in-app sign-in running on this host; its
 *  revision tells every surface to read again. */
export const antigravityChatSignIn = new RevisionedState<{
  auth: AntigravityChatAuth
  flow: AntigravityOwnedSignIn | null
  invalidation?: number
}>({ auth: 'unknown', flow: null })

export const settled = (phase: AntigravityChatSignInState['phase']): boolean =>
  phase !== 'starting' && phase !== 'waiting' && phase !== 'verifying'

async function gcpProjection(
  auth: AntigravityChatAuthConfig,
  env: Readonly<Record<string, string>>
): Promise<{ gcp?: { project: string; location: string } }> {
  if (auth.method === 'oauth-business') {
    return { gcp: { project: auth.gcpProject, location: auth.gcpLocation } }
  }
  if (auth.method !== 'agent-platform') {
    return {}
  }
  const { project, location } = await resolveAgentPlatformProject(auth, env)
  if (!project) {
    throw new AntigravitySignInSentence(ANTIGRAVITY_CLOUD_PROJECT_MISSING)
  }
  return { gcp: { project, location } }
}

/** Writes the chat home's `settings.json` for `auth`, which agy reads to pick the
 *  sign-in method (and gcloud's project); an unchanged file is left alone. */
export async function writeAntigravityChatSettings(
  home: string,
  auth: AntigravityChatAuthConfig,
  env: Readonly<Record<string, string>>,
  assertCurrent?: () => void
): Promise<void> {
  const path = join(home, ANTIGRAVITY_ACP_HOME, 'settings.json')
  const projection = JSON.stringify({
    auth: { type: auth.method },
    ...(await gcpProjection(auth, env))
  })
  // Unchanged settings cost no durable write, so a listing or a start mostly writes nothing.
  if ((await readFile(path, 'utf8').catch(() => null)) === projection) {
    return
  }
  try {
    await writeFileDurableIfCurrent(
      durableWriteTempPath(path),
      path,
      projection,
      () => {
        assertCurrent?.()
        return true
      },
      0o600
    )
  } catch (cause) {
    assertCurrent?.()
    throw new AntigravitySignInSentence(
      'Antigravity account settings could not be prepared. Check that Orca can write its data folder and try again.',
      { cause }
    )
  }
}

export const subscribeAntigravityChatSignIn = (onChange: () => void): (() => void) =>
  antigravityChatSignIn.subscribe(onChange)

/** Hide the flow ID and sign-in link from other clients. */
export function readAntigravityChatSignInStatus(owner: string): AntigravityChatSignInStatus {
  const { value, revision } = antigravityChatSignIn.get()
  const invalidation = value.invalidation ? { invalidation: value.invalidation } : {}
  if (!value.flow) {
    return { revision, auth: value.auth, flow: null, ...invalidation }
  }
  const { owner: starter, ...state } = value.flow
  const { phase, error, errorCode, verificationRequired } = state
  const flow =
    starter === owner ? state : { flowId: null, phase, error, errorCode, verificationRequired }
  return { revision, auth: value.auth, flow, ...invalidation }
}

export type AgyInvocation = { command: string; prefixArgs?: readonly string[] }
type AgySignInLaunch = AgyInvocation & { env: Record<string, string>; proxyFallbackReason?: string }

export type AntigravityChatSignInHost = {
  profile?: ProfileLogin
  /** agy and the environment a chat on agy's own home runs it with. */
  agy(signal: AbortSignal): Promise<AgySignInLaunch>
  /** Runs synchronously before `signedIn` publishes so re-reads see invalidated caches. */
  beforeSignedIn?: (invocation?: AgyInvocation) => boolean | void
  /** agy's login changed: whatever vouched for or ran on the previous one reads it again, and an
   *  added account is saved before the flow ends; a rejection (that save failed) ends it failed. */
  signedIn(intent: AntigravityChatSignInIntent): Promise<void> | void
  /** Runs before the sign-in hold releases when `agy` was spawned and exited without completing. */
  afterFailedSignIn?: () => Promise<void> | void
}

/** Runs the host's `signedIn` work; when the account it adds isn't saved, the flow ends failed. */
export async function runSignedInWork(
  host: AntigravityChatSignInHost,
  flowId: string,
  intent: AntigravityChatSignInIntent
): Promise<void> {
  try {
    await host.signedIn(intent)
  } catch (cause) {
    const reason = errorMessage(cause)
    console.warn('[antigravity] agy signed in, but the account was not saved:', reason)
    const { value } = antigravityChatSignIn.get()
    if (value.flow?.flowId === flowId) {
      const error = `Antigravity signed in, but Orca couldn't save the account: ${reason}`
      antigravityChatSignIn.set({ ...value, flow: { ...value.flow, phase: 'failed', error } })
    }
    throw cause
  }
}
