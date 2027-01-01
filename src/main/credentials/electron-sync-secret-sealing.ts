import { getSecretStore, type SecretStore } from '#shared/secure-storage/secret-store'

const ELECTRON_SYNC_FORMAT = 'electron-sync' as const
const MAX_CONCURRENT_ASYNC_SECRET_OPS = 8
let activeAsyncSecretOps = 0
const asyncSecretWaiters: (() => void)[] = []

export type SealedOrPlaintextSecret =
  | { kind: 'encrypted'; payload: Buffer }
  | { kind: 'plaintext'; payload: Buffer }

async function withAsyncSecretSlot<T>(run: () => Promise<T>): Promise<T> {
  while (activeAsyncSecretOps >= MAX_CONCURRENT_ASYNC_SECRET_OPS) {
    await new Promise<void>((resolve) => {
      asyncSecretWaiters.push(resolve)
    })
  }
  activeAsyncSecretOps += 1
  try {
    return await run()
  } finally {
    activeAsyncSecretOps -= 1
    asyncSecretWaiters.shift()?.()
  }
}

export function isElectronSyncEncryptionAvailable(store: SecretStore = getSecretStore()): boolean {
  return store.isEncryptionAvailable(ELECTRON_SYNC_FORMAT)
}

// A backend started while locked can still have a negative status after unlock.
export async function canUnsealElectronSyncSecret(): Promise<boolean> {
  return (
    isElectronSyncEncryptionAvailable() ||
    (await liveElectronSyncEncryptionAvailable().catch(() => false)) === true
  )
}

export async function sealElectronSyncSecret(
  plainText: string,
  store: SecretStore = getSecretStore()
): Promise<Buffer> {
  const encryptAsync = store.encryptStringAsync
  return encryptAsync
    ? await withAsyncSecretSlot(() => encryptAsync.call(store, plainText, ELECTRON_SYNC_FORMAT))
    : store.encryptString(plainText)
}

// One live answer can cover both the read and the write of a provider edit.
export async function liveElectronSyncEncryptionAvailable(
  store: SecretStore = getSecretStore()
): Promise<boolean | undefined> {
  const refreshStatus = store.refreshStatus
  if (refreshStatus) {
    const status = await withAsyncSecretSlot(() => refreshStatus.call(store))
    return status.electronSyncAvailable
  }
  if (store.encryptStringAsync) {
    throw new Error('secrets_unavailable: encryption is unavailable')
  }
  // Local stores check synchronously at the actual read or write, after any network verification.
  return undefined
}

// Connection-backed stores allow plaintext only after a live desktop status confirms electron-sync encryption is unavailable.
export async function sealElectronSyncSecretOrPlaintext(
  plainText: string,
  store: SecretStore = getSecretStore(),
  liveAvailable?: boolean
): Promise<SealedOrPlaintextSecret> {
  let available: boolean | undefined = liveAvailable ?? isElectronSyncEncryptionAvailable(store)
  if (liveAvailable === undefined && !available && store.encryptStringAsync) {
    available = await liveElectronSyncEncryptionAvailable(store)
  }
  return available
    ? { kind: 'encrypted', payload: await sealElectronSyncSecret(plainText, store) }
    : { kind: 'plaintext', payload: Buffer.from(plainText, 'utf8') }
}

export async function unsealElectronSyncSecret(
  cipher: Buffer,
  store: SecretStore = getSecretStore()
): Promise<string> {
  const decryptAsync = store.decryptStringAsync
  return decryptAsync
    ? await withAsyncSecretSlot(() => decryptAsync.call(store, cipher, ELECTRON_SYNC_FORMAT))
    : store.decryptString(cipher)
}
