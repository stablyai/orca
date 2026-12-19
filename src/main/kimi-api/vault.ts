import { readFile, rm, stat } from 'node:fs/promises'
import { getSecretStore } from '../../shared/secure-storage/secret-store'
import {
  hardenCredentialFile,
  inCredentialFileOrder,
  stageCredentialFile
} from '../credentials/credential-file-io'

function keychain() {
  const store = getSecretStore()
  if (
    !store.isEncryptionAvailable() ||
    store.describeSealing?.().kind !== 'os-keychain' ||
    store.mockKeychain?.()
  ) {
    throw new Error('OS keychain required')
  }
  return store
}

/** Separate desktop vault. Requires OS-backed encryption and an explicitly saved key. */
export function createKimiVault(path: string) {
  return {
    read: (): Promise<{ key: string; automatic: boolean; hidden?: boolean } | null> =>
      inCredentialFileOrder(path, async () => {
        let cipher: Buffer
        try {
          await stat(path)
          await hardenCredentialFile(path)
          cipher = await readFile(path)
        } catch (error) {
          if (
            typeof error === 'object' &&
            error !== null &&
            'code' in error &&
            error.code === 'ENOENT'
          ) {
            return null
          }
          throw error
        }
        const plain = keychain().decryptString(cipher)
        // Legacy keys cannot contain line breaks and always start with polling off.
        const match = /^(?:(v1:[01]|v2:off|v2:on|v2:hidden)\n)?([!-~]{1,4096})$/.exec(plain)
        if (!match) {
          throw new Error('Invalid stored credential')
        }
        const mode = match[1]
        return {
          key: match[2],
          automatic: mode === 'v1:1' || mode === 'v2:on',
          hidden: mode?.startsWith('v2:') ? mode === 'v2:hidden' : undefined
        }
      }),
    replace: (key: string | null, automatic = false, hidden = false) =>
      inCredentialFileOrder(path, async () => {
        if (key === null) {
          return rm(path, { force: true })
        }
        if (!/^[!-~]{1,4096}$/.test(key)) {
          throw new Error('Invalid API key')
        }
        const plain = `v2:${hidden ? 'hidden' : automatic ? 'on' : 'off'}\n${key}`
        const cipher = keychain().encryptString(plain)
        if (
          !(await stageCredentialFile(path, cipher, {
            createDirectory: true,
            durable: true,
            requirePrivateWindowsFile: true
          }))
        ) {
          throw new Error('Cannot store credential')
        }
      })
  }
}
