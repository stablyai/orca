import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { OrcaProfileAuthStatus } from '#shared/orca-profiles/orca-profiles'

const AVATAR_PREFIX = 'orca:account-avatar:'
const PENDING_PREFIX = 'orca:account-avatar-pending:'
const SIGNED_OUT_PREFIX = 'orca:account-avatar-signed-out:'
const listeners = new Set<() => void>()

export type OrcaAccountAvatarWrite = {
  key: string
  token: string
}

export type OrcaAccountAvatarSignOut = OrcaAccountAvatarWrite

type SignOutFence = {
  signedOut: boolean
  attempts: string[]
}

function pendingKey(key: string): string {
  return PENDING_PREFIX + key.slice(AVATAR_PREFIX.length)
}

function signOutKey(key: string): string {
  return SIGNED_OUT_PREFIX + key.slice(AVATAR_PREFIX.length)
}

function readSignOutFence(key: string): SignOutFence {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(signOutKey(key)) ?? 'null')
    if (
      value &&
      typeof value === 'object' &&
      'signedOut' in value &&
      typeof value.signedOut === 'boolean' &&
      'attempts' in value &&
      Array.isArray(value.attempts) &&
      value.attempts.every((attempt) => typeof attempt === 'string')
    ) {
      return { signedOut: value.signedOut, attempts: value.attempts }
    }
  } catch {}
  return { signedOut: false, attempts: [] }
}

function writeSignOutFence(key: string, fence: SignOutFence): void {
  if (!fence.signedOut && fence.attempts.length === 0) {
    localStorage.removeItem(signOutKey(key))
  } else {
    localStorage.setItem(signOutKey(key), JSON.stringify(fence))
  }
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
    const signOut = readSignOutFence(write.key)
    if (
      localStorage.getItem(pendingKey(write.key)) !== write.token ||
      signOut.signedOut ||
      signOut.attempts.length > 0
    ) {
      return false
    }
    localStorage.setItem(write.key, src)
    notifyAvatarChanged()
    return true
  })
}

export async function beginOrcaAccountAvatarSignOut(
  key: string
): Promise<OrcaAccountAvatarSignOut> {
  return withAvatarLock(key, () => {
    const token = createNonSecureContextUuid()
    const fence = readSignOutFence(key)
    writeSignOutFence(key, { ...fence, attempts: [...fence.attempts, token] })
    localStorage.removeItem(pendingKey(key))
    return { key, token }
  })
}

export async function completeOrcaAccountAvatarSignOut(
  signOut: OrcaAccountAvatarSignOut,
  succeeded: boolean
): Promise<void> {
  await withAvatarLock(signOut.key, () => {
    const fence = readSignOutFence(signOut.key)
    writeSignOutFence(signOut.key, {
      signedOut: fence.signedOut || succeeded,
      attempts: fence.attempts.filter((attempt) => attempt !== signOut.token)
    })
    localStorage.removeItem(pendingKey(signOut.key))
  })
}

export async function clearOrcaAccountAvatarSignOut(key: string): Promise<void> {
  await withAvatarLock(key, () => {
    const fence = readSignOutFence(key)
    writeSignOutFence(key, { signedOut: false, attempts: fence.attempts })
  })
}

export async function restoreDefaultOrcaAccountAvatar(key: string): Promise<void> {
  await withAvatarLock(key, () => {
    localStorage.removeItem(pendingKey(key))
    localStorage.removeItem(key)
    notifyAvatarChanged()
  })
}
