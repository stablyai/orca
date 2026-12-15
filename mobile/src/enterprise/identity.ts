import { z } from 'zod'
import { isEnterpriseIdentityAllowed } from './access-events'
import {
  exchangeIdentity,
  hostResponse,
  IdentityDenied,
  postIdentity,
  proofResponse,
  type SessionResponse
} from './identity-api'
import { authorizeEnterprise, checkSignInCancelled } from './identity-browser'

const KEY = 'orca.enterprise.identity.v1'
const storedIdentity = z.object({
  userId: z.string().min(1),
  email: z.string().min(1),
  orgIds: z.array(z.string().min(1)).length(1),
  verifiedAt: z.number().positive()
})
const storedSession = z.object({ identity: storedIdentity, refreshToken: z.string().min(1) })
export type EnterpriseIdentity = z.infer<typeof storedIdentity>
type Session = z.infer<typeof storedSession> & { accessToken?: string; expiresAt?: number }
type SignInOptions = {
  ssoDomainHint?: string | null
  allowedOrgIds?: readonly string[] | null
  chooseOrg?: (organizations: { orgId: string; name: string }[]) => Promise<string>
  signal?: AbortSignal
}

const listeners = new Set<(identity: EnterpriseIdentity | null) => void>()
let current: Session | null | undefined
let writes = Promise.resolve()
let generation = 0
let refreshing: Promise<Session | null> | undefined

// Serialize refresh-token rotation and keychain mutations even when foregrounding during a reconnect.
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const next = writes.then(task)
  writes = next.then(
    () => {},
    () => {}
  )
  return next
}

async function load(): Promise<Session | null> {
  if (current !== undefined) {
    return current
  }
  const store = await import('expo-secure-store')
  const value = await store.getItemAsync(KEY)
  try {
    current = value ? storedSession.parse(JSON.parse(value)) : null
  } catch {
    await clear()
    return null
  }
  return current
}

function notify(session: Session | null): void {
  current = session
  for (const listener of listeners) {
    listener(session?.identity ?? null)
  }
}

function logout(refreshToken: string): void {
  void postIdentity('logout', { refreshToken }).catch(() => {})
}

async function clear(): Promise<void> {
  notify(null)
  const store = await import('expo-secure-store')
  await store.deleteItemAsync(KEY)
}

async function save(
  data: SessionResponse,
  expectedOrg: string,
  epoch: number,
  signal?: AbortSignal
): Promise<Session> {
  if (data.mfaRequired) {
    throw new IdentityDenied('enterprise_mfa_required')
  }
  if (data.capabilities.teamPolicy?.mobileAccess === 'disabled') {
    throw new IdentityDenied('enterprise_mobile_disabled')
  }
  if (
    data.cloud.activeOrgId !== expectedOrg ||
    !data.organizations.some((org) => org.orgId === expectedOrg)
  ) {
    throw new IdentityDenied('enterprise_org_required')
  }
  const identity = {
    orgIds: [expectedOrg],
    email: data.cloud.email,
    userId: data.cloud.userId,
    verifiedAt: Date.now()
  }
  const { refreshToken, accessToken, expiresAt } = data
  const store = await import('expo-secure-store')
  checkSignInCancelled(signal)
  if (epoch !== generation) {
    throw new IdentityDenied('enterprise_sign_in_cancelled')
  }
  await store.setItemAsync(KEY, JSON.stringify({ identity, refreshToken }), {
    keychainAccessible: store.WHEN_UNLOCKED_THIS_DEVICE_ONLY
  })
  if (signal?.aborted || epoch !== generation) {
    await clear()
    throw new IdentityDenied('enterprise_sign_in_cancelled')
  }
  const session = { identity, refreshToken, accessToken, expiresAt }
  notify(session)
  return session
}

function refresh(): Promise<Session | null> {
  if (refreshing) {
    return refreshing
  }
  const epoch = generation
  const operation = serialize(async () => {
    const previous = await load()
    if (!previous || epoch !== generation) {
      return null
    }
    let data: SessionResponse | undefined
    try {
      data = await exchangeIdentity('refresh', { refreshToken: previous.refreshToken })
      if (data.cloud.userId !== previous.identity.userId) {
        throw new IdentityDenied('enterprise_session_invalid')
      }
      return await save(data, previous.identity.orgIds[0]!, epoch)
    } catch (error) {
      if (!data && !(error instanceof IdentityDenied)) {
        throw error
      }
      if (data) {
        logout(data.refreshToken)
      }
      await clear()
      return null
    }
  }).finally(() => {
    if (refreshing === operation) {
      refreshing = undefined
    }
  })
  refreshing = operation
  return operation
}

export function subscribeEnterpriseIdentity(
  listener: (identity: EnterpriseIdentity | null) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function hasEnterpriseIdentity(): boolean {
  return Boolean(current)
}

export async function getEnterpriseIdentity(
  options: { forceRefresh?: boolean } = {}
): Promise<EnterpriseIdentity | null> {
  const session = await (options.forceRefresh ? refresh() : serialize(load))
  return session?.identity ?? null
}

export async function signOutEnterprise(): Promise<void> {
  generation++
  await serialize(async () => {
    const previous = await load()
    await clear()
    if (previous) {
      logout(previous.refreshToken)
    }
  })
}

export async function signInEnterprise(options: SignInOptions = {}): Promise<EnterpriseIdentity> {
  const epoch = generation
  const code = await authorizeEnterprise(options.ssoDomainHint, options.signal)
  let session = await exchangeIdentity('session', code)
  try {
    checkSignInCancelled(options.signal)
    const allowed = session.organizations.filter(
      (org) => !options.allowedOrgIds?.length || options.allowedOrgIds.includes(org.orgId)
    )
    const orgId = allowed.length > 1 ? await options.chooseOrg?.(allowed) : allowed[0]?.orgId
    if (!orgId || !allowed.some((org) => org.orgId === orgId)) {
      throw new IdentityDenied('enterprise_org_required')
    }
    checkSignInCancelled(options.signal)
    if (orgId !== session.cloud.activeOrgId) {
      await postIdentity('org', { orgId }, session.accessToken)
      session = await exchangeIdentity('refresh', { refreshToken: session.refreshToken })
    }
    return await serialize(async () => {
      const previous = await load()
      const saved = await save(session, orgId, epoch, options.signal)
      generation++
      if (previous) {
        logout(previous.refreshToken)
      }
      return saved.identity
    })
  } catch (error) {
    logout(session.refreshToken)
    throw error
  }
}

function challengeFor(transcript: string): string {
  const challenge = transcript.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  if (!/^[a-zA-Z0-9_-]{22,256}$/.test(challenge)) {
    throw new Error('enterprise_challenge_invalid')
  }
  return challenge
}

export async function getEnterpriseProof(transcript: string): Promise<string | null> {
  const challenge = challengeFor(transcript)
  const epoch = generation
  let session = await serialize(load)
  if (!session) {
    return null
  }
  if (!session.accessToken || !session.expiresAt || session.expiresAt <= Date.now() + 30000) {
    session = await refresh()
  }
  if (
    !session?.accessToken ||
    !isEnterpriseIdentityAllowed(session.identity) ||
    generation !== epoch
  ) {
    return null
  }
  try {
    const result = proofResponse.parse(
      await postIdentity('proof', { role: 'mobile', challenge }, session.accessToken)
    )
    if (
      epoch !== generation ||
      !current ||
      !isEnterpriseIdentityAllowed(current.identity) ||
      result.expiresAt <= Date.now() ||
      result.userId !== session.identity.userId ||
      !result.orgIds.includes(session.identity.orgIds[0]!)
    ) {
      throw new IdentityDenied('enterprise_proof_invalid')
    }
    return result.proof
  } catch (error) {
    if (!(error instanceof IdentityDenied)) {
      throw error
    }
    if (epoch === generation) {
      await signOutEnterprise()
    }
    return null
  }
}

export async function verifyEnterpriseHostProof(
  transcript: string,
  proof: string
): Promise<boolean> {
  const session = current
  if (!session || !isEnterpriseIdentityAllowed(session.identity)) {
    return false
  }
  const epoch = generation
  try {
    const result = hostResponse.parse(
      await postIdentity('verify', {
        role: 'host',
        challenge: challengeFor(transcript),
        proof,
        orgIds: session.identity.orgIds
      })
    )
    return (
      epoch === generation &&
      !!current &&
      isEnterpriseIdentityAllowed(current.identity) &&
      result.expiresAt > Date.now() &&
      result.orgIds.includes(session.identity.orgIds[0]!)
    )
  } catch {
    return false
  }
}
