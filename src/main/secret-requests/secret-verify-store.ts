// Values sealed by `orca secret set` for verify-only requests; only a match/mismatch ever leaves.
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  sealProjectSecretString,
  unsealProjectSecretString,
  writePrivateSecretStoreFile
} from '../credentials/project-secrets/project-secret-sealing'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'

type SealedVerifyValues = { version: 1; sealed: Record<string, string> }

export type SecretVerifyStore = {
  has: (name: string) => Promise<boolean>
  set: (name: string, value: string) => Promise<void>
  /** Null when no value is set for `name`. */
  matches: (name: string, answer: string) => Promise<boolean | null>
}

// Digests have one length, so the comparison takes the same time whatever the answer's length.
const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest()

export function createSecretVerifyStore(
  filePath: () => string = () => join(getProfileUserDataPath(), 'secret-verify-values.json')
): SecretVerifyStore {
  let writes: Promise<unknown> = Promise.resolve()

  const read = async (): Promise<SealedVerifyValues> => {
    try {
      const parsed: unknown = JSON.parse(await readFile(filePath(), 'utf8'))
      if (
        parsed &&
        typeof parsed === 'object' &&
        'sealed' in parsed &&
        parsed.sealed &&
        typeof parsed.sealed === 'object'
      ) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked to be an object; entries are checked on use
        return { version: 1, sealed: parsed.sealed as Record<string, string> }
      }
    } catch {
      // A missing or unreadable file holds no values.
    }
    return { version: 1, sealed: {} }
  }

  const sealedOf = async (name: string): Promise<string | null> => {
    const sealed = (await read()).sealed
    const blob = Object.hasOwn(sealed, name) ? sealed[name] : undefined
    return typeof blob === 'string' ? blob : null
  }

  return {
    has: async (name) => (await sealedOf(name)) !== null,
    set: (name, value) => {
      const run = writes.then(async () => {
        const blob = await sealProjectSecretString(value)
        const data = await read()
        data.sealed[name] = blob
        await writePrivateSecretStoreFile(filePath(), JSON.stringify(data, null, 2))
      })
      writes = run.catch(() => undefined)
      return run
    },
    matches: async (name, answer) => {
      const blob = await sealedOf(name)
      if (blob === null) {
        return null
      }
      return timingSafeEqual(digest(unsealProjectSecretString(blob)), digest(answer))
    }
  }
}
