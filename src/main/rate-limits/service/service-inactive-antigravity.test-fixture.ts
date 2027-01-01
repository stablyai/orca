import {
  AntigravityAccountService,
  type AntigravityCredentialBackend
} from '../../antigravity/accounts/native-account-service'
import type {
  AntigravityAccountStore,
  AntigravityAccountVault,
  StoredAntigravityAccount
} from '../../antigravity/accounts/native-account-store'
import { parseAntigravityNativeCredential } from '../../antigravity/credentials/native-credential-codec'
import { createAntigravityAccountUsageRecorderForService } from '../providers/antigravity/antigravity-account-usage'
import { RateLimitService } from './rate-limit-service'

export function createHarness(
  accounts: StoredAntigravityAccount[],
  activeCredential: string | null,
  readError: Error | null = null,
  privateUserData?: string
) {
  let vault: AntigravityAccountVault = {
    selectedAccountId: accounts[0]?.id ?? null,
    accounts: structuredClone(accounts)
  }
  let current = activeCredential
  let writeCount = 0
  const store: AntigravityAccountStore = {
    read: async () => {
      if (readError) {
        throw readError
      }
      return structuredClone(vault)
    },
    write: async (next) => {
      writeCount += 1
      vault = structuredClone(next)
    }
  }
  const writes: string[] = []
  const read = async () => (current ? parseAntigravityNativeCredential(current) : null)
  const backend: AntigravityCredentialBackend = {
    read,
    readWithoutPrompt: async () => ({ credential: await read() }),
    automaticSelection: async () => true,
    write: async (contents, _expected, beforeWrite) => {
      beforeWrite?.()
      writes.push(contents)
      current = contents
    }
  }
  const rateLimits = new RateLimitService()
  const restore = { signInHoldsLogin: () => false, mayHaveDrifted: () => true }
  const service = new AntigravityAccountService(
    store,
    backend,
    Date.now,
    restore,
    () => true,
    privateUserData
  )
  const recorder = createAntigravityAccountUsageRecorderForService(service)
  rateLimits.setAntigravityAccountUsageRecorder(recorder)
  return {
    rateLimits,
    recorder,
    service,
    setReadError: (error: Error | null) => {
      readError = error
    },
    getVault: () => vault,
    writes,
    getWriteCount: () => writeCount,
    setActiveCredential: (n: string | null) => {
      current = n
    }
  }
}
