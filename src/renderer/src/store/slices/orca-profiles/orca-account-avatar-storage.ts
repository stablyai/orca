import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { OrcaProfileAuthStatus } from '#shared/orca-profiles/orca-profiles'

const AVATAR_PREFIX = 'orca:account-avatar:'
const PENDING_PREFIX = 'orca:account-avatar-pending:'
const listeners = new Set<() => void>()

export type OrcaAccountAvatarWrite = {
  key: string
  token: string
}

function pendingKey(key: string): string {
  return PENDING_PREFIX + key.slice(AVATAR_PREFIX.length)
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
    ? AVATAR_PREFIX + JSON.stringify([status.signInOrigin, status.cloud.userId])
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

export async function beginOrcaAccountAvatarWrite(key: string): Promise<OrcaAccountAvatarWrite> {
  return withAvatarLock(key, () => {
    const token = createNonSecureContextUuid()
    localStorage.setItem(pendingKey(key), token)
    return { key, token }
  })
}

export async function commitOrcaAccountAvatarWrite(
  write: OrcaAccountAvatarWrite,
  src: string
): Promise<boolean> {
  return withAvatarLock(write.key, () => {
    if (localStorage.getItem(pendingKey(write.key)) !== write.token) {
      return false
    }
    localStorage.setItem(write.key, src)
    notifyAvatarChanged()
    return true
  })
}

export async function invalidateOrcaAccountAvatarWrites(key: string): Promise<void> {
  await withAvatarLock(key, () => localStorage.removeItem(pendingKey(key)))
}

export async function restoreDefaultOrcaAccountAvatar(key: string): Promise<void> {
  await withAvatarLock(key, () => {
    localStorage.removeItem(pendingKey(key))
    localStorage.removeItem(key)
    notifyAvatarChanged()
  })
}
