import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type {
  OrcaAccountAvatarSession,
  OrcaProfileAuthStatus
} from '#shared/orca-profiles/orca-profiles'

const AVATAR_PREFIX = 'orca:account-avatar:'
const PENDING_PREFIX = 'orca:account-avatar-pending:'
const listeners = new Set<() => void>()

export type OrcaAccountAvatarWrite = {
  key: string
  token: string
  session: OrcaAccountAvatarSession
}

function pendingKey(key: string): string {
  return PENDING_PREFIX + key.slice(AVATAR_PREFIX.length)
}

function avatarKey(userId: string, signInOrigin?: string): string {
  return AVATAR_PREFIX + JSON.stringify([signInOrigin, userId])
}

async function currentSession(key: string): Promise<OrcaAccountAvatarSession | null> {
  const session = await window.api.orcaProfiles.avatarWriteSession()
  return session && avatarKey(session.userId, session.signInOrigin) === key ? session : null
}

async function withAvatarLock<T>(key: string, run: () => T): Promise<T> {
  return navigator.locks.request(`orca-account-avatar:${key}`, run)
}

function notifyAvatarChanged(): void {
  for (const notify of listeners) {
    notify()
  }
}

export function orcaAccountAvatarKey(status: OrcaProfileAuthStatus | null): string | null {
  return status?.state === 'connected' && status.cloud?.userId
    ? avatarKey(status.cloud.userId, status.signInOrigin)
    : null
}

export function subscribeOrcaAccountAvatar(onChange: () => void): () => void {
  listeners.add(onChange)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === null || event.key.startsWith(AVATAR_PREFIX)) {
      onChange()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(onChange)
    window.removeEventListener('storage', onStorage)
  }
}

export function readOrcaAccountAvatar(key: string | null): string | null {
  if (!key) {
    return null
  }
  try {
    const value = localStorage.getItem(key)
    return value?.startsWith('data:image/png;base64,') ? value : null
  } catch {
    return null
  }
}

export async function beginOrcaAccountAvatarWrite(
  key: string
): Promise<OrcaAccountAvatarWrite | null> {
  return withAvatarLock(key, async () => {
    const session = await currentSession(key)
    if (!session) {
      return null
    }
    const token = createNonSecureContextUuid()
    localStorage.setItem(pendingKey(key), token)
    return { key, token, session }
  })
}

export async function commitOrcaAccountAvatarWrite(
  write: OrcaAccountAvatarWrite,
  src: string
): Promise<boolean> {
  return withAvatarLock(write.key, async () => {
    const session = await currentSession(write.key)
    if (
      !session ||
      session.profileId !== write.session.profileId ||
      session.generation !== write.session.generation ||
      localStorage.getItem(pendingKey(write.key)) !== write.token
    ) {
      return false
    }
    localStorage.removeItem(pendingKey(write.key))
    localStorage.setItem(write.key, src)
    notifyAvatarChanged()
    return true
  })
}

export async function restoreDefaultOrcaAccountAvatar(key: string): Promise<boolean> {
  return withAvatarLock(key, async () => {
    if (!(await currentSession(key))) {
      return false
    }
    localStorage.removeItem(pendingKey(key))
    localStorage.removeItem(key)
    notifyAvatarChanged()
    return true
  })
}
