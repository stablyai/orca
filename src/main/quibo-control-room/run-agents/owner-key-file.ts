import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { inCredentialFileOrder, stageCredentialFile } from '../../credentials/credential-file-io'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { openSecret, sealSecret } from '../organisation-secrets/secret-sealing'

/** Sealed private keys by the machine id of each engine. */
const KeyFileSchema = lazyZodSchema(() => z.record(z.string(), z.string()))

const keyFilePath = (): string => join(getProfileUserDataPath(), 'quibo-owner-keys.json')

const scopeOf = (machineId: string) => ({
  orgId: machineId,
  projectId: null,
  environment: null,
  name: 'run-agents-owner-key'
})

async function readKeys(): Promise<Record<string, string>> {
  let raw: string
  try {
    raw = await readFile(keyFilePath(), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return {}
    }
    throw error
  }
  return KeyFileSchema.parse(JSON.parse(raw))
}

/** Seals a new key for this computer and returns its public half. */
export async function createOwnerKey(machineId: string): Promise<string> {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const sealed = await sealSecret(
    scopeOf(machineId),
    privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
  )
  await inCredentialFileOrder(keyFilePath(), async () => {
    const keys = { ...(await readKeys()), [machineId]: sealed }
    await stageCredentialFile(keyFilePath(), JSON.stringify(keys, null, 2), {
      createDirectory: true,
      durable: true
    })
  })
  return publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
}

/** Null when this app never turned agents on here. Call it only after the owner confirmed. */
export async function proveOwner(
  machineId: string
): Promise<{ issuedAt: string; signature: string } | null> {
  const keys = await readKeys()
  if (!Object.hasOwn(keys, machineId)) {
    return null
  }
  const key = createPrivateKey({
    key: Buffer.from(await openSecret(scopeOf(machineId), keys[machineId]), 'base64'),
    format: 'der',
    type: 'pkcs8'
  })
  const issuedAt = new Date().toISOString()
  // The engine checks exactly this text (machines/owner-key.ts).
  const statement = JSON.stringify(['quibo-run-agents-off', 1, machineId, issuedAt])
  return { issuedAt, signature: sign(null, Buffer.from(statement), key).toString('base64') }
}
