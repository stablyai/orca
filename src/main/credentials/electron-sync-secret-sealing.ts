import { getSecretStore, type SecretStore } from '#shared/secure-storage/secret-store'

const ELECTRON_SYNC_FORMAT = 'electron-sync' as const
const MAX_CONCURRENT_ASYNC_SECRET_OPS = 8
let activeAsyncSecretOps = 0
const asyncSecretWaiters: (() => void)[] = []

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

export async function sealElectronSyncSecret(
  plainText: string,
  store: SecretStore = getSecretStore()
): Promise<Buffer> {
  const encryptAsync = store.encryptStringAsync
  return encryptAsync
    ? await withAsyncSecretSlot(() => encryptAsync.call(store, plainText, ELECTRON_SYNC_FORMAT))
    : store.encryptString(plainText)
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
