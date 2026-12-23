import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { inCredentialFileOrder, stageCredentialFile } from '../../credentials/credential-file-io'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { SecretScope } from './secret-sealing'

const KeptSecretSchema = lazyZodSchema(() =>
  z.object({
    orgId: z.string(),
    projectId: z.string().nullable(),
    environment: z.enum(['staging', 'production']).nullable(),
    name: z.string(),
    sealed: z.string(),
    /** New for each saved value. */
    revision: z.string(),
    updatedAt: z.number()
  })
)

const DeliverySchema = lazyZodSchema(() =>
  z.object({
    projectId: z.string(),
    name: z.string(),
    revision: z.string(),
    /** When Orca saved the binding; null while it is being written. Any other time means the app changed it. */
    boundAt: z.number().nullable(),
    /** The name was not in the app's list before. */
    declared: z.boolean()
  })
)

/** A credential of the app itself, taken out of its list while its organisation keeps them from agents. */
const HeldBackSchema = lazyZodSchema(() =>
  z.object({ projectId: z.string(), declaration: z.looseObject({ name: z.string() }) })
)

const SecretFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    secrets: z.array(KeptSecretSchema),
    /** Orca project ids of each organisation's apps, as last read from its engine. */
    apps: z.record(z.string(), z.array(z.string())),
    deliveries: z.array(DeliverySchema),
    heldBack: z.array(HeldBackSchema).optional()
  })
)

export type KeptSecret = z.infer<typeof KeptSecretSchema>
export type SecretDelivery = z.infer<typeof DeliverySchema>
export type SecretFile = z.infer<typeof SecretFileSchema>

export class SecretFileError extends Error {
  constructor() {
    super('The saved secrets on this computer could not be read or written.')
  }
}

export const secretFilePath = (): string =>
  join(getProfileUserDataPath(), 'quibo-organisation-secrets.json')

/** Throws when the file is there but unreadable, so it is never replaced by an empty one. */
export async function readSecretFile(path = secretFilePath()): Promise<SecretFile> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { version: 1, secrets: [], apps: {}, deliveries: [] }
    }
    throw new SecretFileError()
  }
  try {
    return SecretFileSchema.parse(JSON.parse(raw))
  } catch {
    throw new SecretFileError()
  }
}

/** One change at a time; `save` may be called more than once. */
export function changeSecretFile<T>(
  change: (file: SecretFile, save: () => Promise<void>) => Promise<T>,
  path = secretFilePath()
): Promise<T> {
  return inCredentialFileOrder(path, async () => {
    const file = await readSecretFile(path)
    return change(file, async () => {
      try {
        await stageCredentialFile(path, JSON.stringify(file, null, 2), {
          createDirectory: true,
          durable: true
        })
      } catch {
        throw new SecretFileError()
      }
    })
  })
}

export const isSameSecret = (left: SecretScope, right: SecretScope): boolean =>
  left.orgId === right.orgId &&
  left.projectId === right.projectId &&
  left.environment === right.environment &&
  left.name === right.name
