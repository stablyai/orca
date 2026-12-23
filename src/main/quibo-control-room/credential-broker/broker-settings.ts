import { appendFile, readFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { inCredentialFileOrder, stageCredentialFile } from '../../credentials/credential-file-io'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

/** Read by the engine too (`broker-switch.ts` there), also while Quibo is closed. */
const SettingsSchema = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    /** The organisations whose switch is on. */
    organisations: z.array(
      z.object({
        orgId: z.string(),
        /** The computer the engine runs on, which is how it knows that this is about itself. */
        machineId: z.string(),
        /**
         * The GitHub repository of each folder, as it was before any agent could change it: the
         * folders of all sessions share one Git config.
         */
        repositories: z.record(z.string(), z.string())
      })
    )
  })
)
export type BrokerSettings = z.infer<typeof SettingsSchema>

const settingsPath = (): string => join(getProfileUserDataPath(), 'quibo-credential-broker.json')
const auditPath = (): string => join(getProfileUserDataPath(), 'quibo-credential-broker.log')
const MAX_AUDIT_BYTES = 2 * 1024 * 1024

/** Throws when it cannot be read: that must not look like a switch that is off. */
export async function readBrokerSettings(): Promise<BrokerSettings> {
  let raw: string
  try {
    raw = await readFile(settingsPath(), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { version: 1, organisations: [] }
    }
    throw error
  }
  return SettingsSchema.parse(JSON.parse(raw))
}

export function changeBrokerSettings(change: (settings: BrokerSettings) => void): Promise<void> {
  const path = settingsPath()
  return inCredentialFileOrder(path, async () => {
    const settings = await readBrokerSettings()
    change(settings)
    await stageCredentialFile(path, JSON.stringify(settings, null, 2), {
      createDirectory: true,
      durable: true
    })
  })
}

export type AuditLine = {
  organisation: string
  who: string
  operation: string
  repository: string | null
  outcome: 'done' | 'failed' | 'refused'
}

/** Never arguments, output or values. */
export async function writeAuditLine(line: AuditLine): Promise<void> {
  const path = auditPath()
  try {
    const size = (await stat(path).catch(() => null))?.size ?? 0
    if (size > MAX_AUDIT_BYTES) {
      await rename(path, `${path}.1`)
    }
    const text = JSON.stringify({ at: new Date().toISOString(), ...line })
    await appendFile(path, `${text}\n`, { mode: 0o600 })
  } catch {
    console.warn('[quibo-broker] could not write the audit line')
  }
}
