import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { EngineError } from '../contracts'

const name = z.string().min(1)
const ids = z.array(name).max(50)

/** Kept outside the repository: it names one organisation's database, people and folders. */
const configSchema = z.strictObject({
  notion: z
    .strictObject({
      /** The environment variable that holds the token; the token itself never goes in this file. */
      tokenEnv: name,
      databaseId: name.optional(),
      dataSourceId: name.optional(),
      idProperty: name.default('Id'),
      statusProperty: name.default('Status'),
      priorityProperty: name.default('Priority'),
      completedProperty: name.default('Completed At'),
      /** The same people as the organisation's Tasks list. Left out, every card counts. */
      people: z.strictObject({ property: name, userIds: ids }).optional(),
      relation: z.strictObject({ property: name, pageIds: ids }).optional()
    })
    .refine(({ databaseId, dataSourceId }) => databaseId || dataSourceId, 'needs a databaseId'),
  /** The folder that holds one folder per ticket, `_done` and `_archive`. */
  herdrTasks: z.string().refine(isAbsolute, 'must be an absolute path'),
  githubOwner: z.string().regex(/^[\w.-]+$/),
  /** Tickets that stay with herdr even without a pull request. */
  heldKeys: z.array(name).default([]),
  projects: z.strictObject({ default: name, byRepo: z.record(z.string(), name).default({}) })
})

export type ExternalConfig = z.infer<typeof configSchema>

export async function readExternalConfig(file: string): Promise<ExternalConfig> {
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    throw new EngineError('invalid', `Cannot read ${file} as JSON`)
  }
  const parsed = configSchema.safeParse(raw)
  if (!parsed.success) {
    throw new EngineError('invalid', `${file}:\n${z.prettifyError(parsed.error)}`)
  }
  return parsed.data
}
