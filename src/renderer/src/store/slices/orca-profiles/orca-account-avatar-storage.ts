import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { OrcaAccountAvatarLifecycle } from '#shared/orca-profiles/orca-account-avatar-lifecycle'
import type { OrcaProfileAuthStatus } from '#shared/orca-profiles/orca-profiles'

const AVATAR_PREFIX = 'orca:account-avatar:'
const PENDING_PREFIX = 'orca:account-avatar-pending:'
const LIFECYCLE_PREFIX = 'orca:account-avatar-lifecycle:'
const listeners = new Set<() => void>()

export type OrcaAccountAvatarWrite = {
  key: string
  token: string
}

function suffix(key: string): string {
  return key.slice(AVATAR_PREFIX.length)
}

function pendingKey(key: string): string {
  return PENDING_PREFIX + suffix(key)
}

function lifecycleKey(key: string): string {
  return LIFECYCLE_PREFIX + suffix(key)
}

function lifecycleAvatarKey(event: OrcaAccountAvatarLifecycle): string {
  return (
    AVATAR_PREFIX + JSON.stringify([event.account.signInOrigin ?? undefined, event.account.userId])
  )
}

function readLifecycle(key: string): OrcaAccountAvatarLifecycle | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(lifecycleKey(key)) ?? 'null')
    if (
      value &&
      typeof value === 'object' &&
      'authorityId' in value &&
      typeof value.authorityId === 'string' &&
      'generation' in value &&
      typeof value.generation === 'number' &&
      'phase' in value &&
      (value.phase === 'sign-out-started' ||
        value.phase === 'sign-out-failed' ||
        value.phase === 'signed-out' ||
        value.phase === 'signed-in')
    ) {
      const event: OrcaAccountAvatarLifecycle = {
        authorityId: value.authorityId,
        generation: value.generation,
        account: { signInOrigin: null, userId: '' },
        phase: value.phase
      }
      return event
    }
  } catch {}
  return null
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
    const lifecycle = readLifecycle(write.key)
    if (
      localStorage.getItem(pendingKey(write.key)) !== write.token ||
      lifecycle?.phase === 'sign-out-started' ||
      lifecycle?.phase === 'signed-out'
    ) {
      return false
    }
    localStorage.setItem(write.key, src)
    notifyAvatarChanged()
    return true
  })
}

export async function applyOrcaAccountAvatarLifecycle(
  event: OrcaAccountAvatarLifecycle
): Promise<void> {
  const key = lifecycleAvatarKey(event)
  await withAvatarLock(key, () => {
    const current = readLifecycle(key)
    if (current?.authorityId === event.authorityId && current.generation >= event.generation) {
      return
    }
    localStorage.setItem(lifecycleKey(key), JSON.stringify(event))
    localStorage.removeItem(pendingKey(key))
  })
}

export async function restoreDefaultOrcaAccountAvatar(key: string): Promise<void> {
  await withAvatarLock(key, () => {
    localStorage.removeItem(pendingKey(key))
    localStorage.removeItem(key)
    notifyAvatarChanged()
  })
}
