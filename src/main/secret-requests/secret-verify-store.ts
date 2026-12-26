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

  // Only a missing file is empty; any other failure throws, so a set never replaces values it couldn't read.
  const read = async (): Promise<SealedVerifyValues> => {
    let text: string
    try {
      text = await readFile(filePath(), 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return { version: 1, sealed: {} }
      }
      throw error
    }
    const parsed: unknown = JSON.parse(text)
    // Validated before any write, so a set never rewrites a document this version doesn't understand.
    if (
      parsed &&
      typeof parsed === 'object' &&
      'version' in parsed &&
      parsed.version === 1 &&
      'sealed' in parsed &&
      parsed.sealed &&
      typeof parsed.sealed === 'object' &&
      !Array.isArray(parsed.sealed) &&
      Object.values(parsed.sealed).every((blob) => typeof blob === 'string')
    ) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked above: an object of strings
      return { version: 1, sealed: parsed.sealed as Record<string, string> }
    }
    throw new Error('secret_verify_store_invalid')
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
        const { sealed } = await read()
        // A computed key makes an own property, so a name like `__proto__` is kept too.
        const data: SealedVerifyValues = { version: 1, sealed: { ...sealed, [name]: blob } }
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
