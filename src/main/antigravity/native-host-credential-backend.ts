import type { AntigravityCredentialBackend } from './native-account-service'
import { createAntigravityPosixCredentialBackend } from './native-credential-backend'
import {
  antigravityStoreFollowsKeychainLock,
  antigravityUsesFileStoreAsync,
  isAntigravityContainerOrWslHost,
  isAntigravityFileStorageHost
} from './native-file-credentials'
import {
  createAntigravityWindowsCredentialBackend,
  getAntigravityWindowsHome
} from './native-windows-credentials'

export function createAntigravityHostCredentialBackend(home: string): AntigravityCredentialBackend {
  if (process.platform === 'win32') {
    return createAntigravityWindowsCredentialBackend(getAntigravityWindowsHome(process.env))
  }
  if (antigravityStoreFollowsKeychainLock(process.env)) {
    return createKeychainLockCredentialBackend(home)
  }
  return createAntigravityPosixCredentialBackend(
    home,
    isAntigravityFileStorageHost(process.env) ||
      (process.platform === 'linux' && isAntigravityContainerOrWslHost())
  )
}

/** Picks agy's store at each operation, since the keychain can lock or unlock in between. */
function createKeychainLockCredentialBackend(home: string): AntigravityCredentialBackend {
  const files = createAntigravityPosixCredentialBackend(home, true)
  const keychain = createAntigravityPosixCredentialBackend(home, false)
  const current = async () =>
    (await antigravityUsesFileStoreAsync(process.env)) ? files : keychain
  return {
    automaticSelection: async () => (await current()).automaticSelection?.() ?? true,
    read: async () => (await current()).read(),
    async readWithoutPrompt() {
      const backend = await current()
      return backend.readWithoutPrompt?.() ?? { credential: await backend.read() }
    },
    write: async (...args) => (await current()).write(...args)
  }
}
