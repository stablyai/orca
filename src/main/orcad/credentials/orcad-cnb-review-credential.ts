import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { SecretStore } from '../../../shared/secure-storage/secret-store'
import { inCredentialFileOrder, stageCredentialFile } from '../../credentials/credential-file-io'

export function createOrcadCnbReviewCredential(userDataPath: string, store: SecretStore) {
  const path = join(userDataPath, 'cnb-review', 'token.enc')
  const canSeal = () => store.describeSealing?.().kind === 'host-key'
  return {
    async read(): Promise<string | null> {
      if (!canSeal()) {
        return null
      }
      try {
        return store.decryptString(await readFile(path))
      } catch {
        return null
      }
    },
    async save(token: string): Promise<void> {
      if (!canSeal()) {
        throw new Error('CNB credentials require an available Orca server credential key.')
      }
      try {
        const sealed = store.encryptString(token)
        await inCredentialFileOrder(path, () =>
          stageCredentialFile(path, sealed, {
            createDirectory: true,
            durable: true,
            requirePrivateWindowsFile: true
          })
        )
      } catch {
        throw new Error('Could not save the CNB credential in protected server storage.')
      }
    },
    async clear(): Promise<void> {
      try {
        await inCredentialFileOrder(path, () => rm(path, { force: true }))
      } catch {
        throw new Error('Could not remove the CNB credential from server storage.')
      }
    }
  }
}
