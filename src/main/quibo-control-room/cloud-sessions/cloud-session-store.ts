import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { isCloudSessionId, QuiboCloudSessionSchema } from '../../../shared/quibo/cloud-session'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const CloudSessionRecordSchema = lazyZodSchema(() =>
  QuiboCloudSessionSchema.extend({
    /** `owner/name` on GitHub; null for a folder without a GitHub remote. */
    repo: z
      .string()
      .regex(/^[\w.-]+\/[\w.-]+$/)
      .nullable()
  })
)

export type CloudSessionRecord = z.infer<typeof CloudSessionRecordSchema>

/** In the home folder, not the app's data folder, so launch scripts can write here without Quibo. */
export function cloudSessionsDir(): string {
  return join(homedir(), '.quibo', 'cloud-sessions')
}

async function readRecord(file: string): Promise<CloudSessionRecord | null> {
  try {
    return CloudSessionRecordSchema.parse(JSON.parse(await readFile(file, 'utf8')))
  } catch {
    return null
  }
}

export async function listCloudSessionRecords(
  dir = cloudSessionsDir()
): Promise<CloudSessionRecord[]> {
  const names = await readdir(dir).catch(() => [])
  const records = await Promise.all(
    names.filter((name) => name.endsWith('.json')).map((name) => readRecord(join(dir, name)))
  )
  return records
    .filter((record) => record !== null)
    .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
}

export async function saveCloudSessionRecord(
  record: CloudSessionRecord,
  dir = cloudSessionsDir()
): Promise<void> {
  const file = join(dir, `${CloudSessionRecordSchema.parse(record).id}.json`)
  const temporary = `${file}.${randomUUID()}.tmp`
  await mkdir(dir, { recursive: true })
  try {
    await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
    await rename(temporary, file)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

/** Adds a session, or updates where it was launched from while keeping its known branch and PR. */
export async function registerCloudSession(
  session: Pick<CloudSessionRecord, 'id' | 'ticket' | 'projectPath' | 'repo'>,
  dir = cloudSessionsDir()
): Promise<CloudSessionRecord> {
  if (!isCloudSessionId(session.id)) {
    throw new Error('Not a Claude cloud session id.')
  }
  const known = await readRecord(join(dir, `${session.id}.json`))
  const record: CloudSessionRecord = {
    recordedAt: new Date().toISOString(),
    status: 'unknown',
    branch: null,
    prNumber: null,
    ...known,
    ...session,
    ticket: session.ticket ?? known?.ticket ?? null
  }
  await saveCloudSessionRecord(record, dir)
  return record
}
