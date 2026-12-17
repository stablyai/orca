import type { WeComBotCredential } from './wecom-credential-store'
import { WeComJobSchema } from './wecom-reminders'
import { readFile, unlink } from 'node:fs/promises'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
import {
  CredentialDecryptionError,
  readStoredCredentialToken
} from '../credentials/integration-credential-file'

// Unlinks retain only the two IDs needed to finish removing a card after a crash.
type Registrations = { bots: Record<string, WeComBotCredential>; unlinks: Record<string, string> }
export const WeComBotCredentialSchema = lazyZodSchema(() =>
  z.object({
    wecomBotId: z.string().min(1),
    secret: z.string().min(1),
    botId: z.string().min(1),
    ownerWecomUserId: z.string().min(1).optional(),
    ownerName: z.string().optional(),
    botName: z.string().optional(),
    receipts: z
      .array(z.object({ id: z.string(), at: z.number(), result: z.string() }))
      .max(1000)
      .optional(),
    pendingRemoval: z.literal(true).optional(),
    jobs: z.array(WeComJobSchema).max(100).optional(),
    installationId: z.string().min(1).optional(),
    updatedAt: z.string().min(1)
  })
)

// Record parsers can drop keys inherited from Object.prototype. Validate entries as
// tuples so every accepted BotID survives a round trip, including "__proto__".
function registrationMap<T extends z.ZodType>(value: T) {
  return z
    .preprocess(
      (input) =>
        input && typeof input === 'object' && !Array.isArray(input) ? Object.entries(input) : null,
      z.array(z.tuple([z.string().min(1), value]))
    )
    .transform((entries) => Object.fromEntries(entries))
}

const WeComBotsFileSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    unlinks: registrationMap(z.string().min(1)).optional(),
    bots: registrationMap(WeComBotCredentialSchema)
  })
)

function isEnoentError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export async function readRegistrations(filePath: string): Promise<Registrations> {
  let raw: Buffer
  try {
    raw = await readFile(filePath)
  } catch (error: unknown) {
    // A profile folder removed under this host reads as no saved bot, never as a crash.
    if (isEnoentError(error)) {
      return { bots: Object.create(null), unlinks: Object.create(null) }
    }
    throw error
  }
  const token = await readStoredCredentialToken('WeCom', raw)
  if (!token) {
    throw new CredentialDecryptionError('WeCom')
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(token)
  } catch {
    throw new CredentialDecryptionError('WeCom')
  }
  const parsed = WeComBotsFileSchema.safeParse(parsedJson)
  if (!parsed.success) {
    throw new CredentialDecryptionError('WeCom')
  }
  return {
    bots: Object.assign(Object.create(null), parsed.data.bots),
    unlinks: Object.assign(Object.create(null), parsed.data.unlinks)
  }
}

export async function writeRegistrations(
  filePath: string,
  { bots, unlinks }: Registrations
): Promise<void> {
  if (Object.keys(bots).length === 0 && Object.keys(unlinks).length === 0) {
    try {
      await unlink(filePath)
    } catch (error) {
      if (!isEnoentError(error)) {
        throw error
      }
    }
    return
  }
  await writeSealedConnectorCredentials(
    'WeCom',
    filePath,
    JSON.stringify({ version: 1, bots, unlinks: Object.keys(unlinks).length ? unlinks : undefined })
  )
}
