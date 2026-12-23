import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { scrubDeep } from '../../../packages/quibo/src/redaction'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  QuiboTicketDiagramsSchema,
  type QuiboTicketDiagrams
} from '../../../shared/quibo/ticket-changes'

const folder = (): string => join(getAppEnvironment().getPath('userData'), 'quibo-ticket-diagrams')

export function ticketDiagramsKey(ticket: { orgName: string; ticketId: string }): string {
  return createHash('sha256')
    .update(JSON.stringify([ticket.orgName, ticket.ticketId]))
    .digest('hex')
}

/** Null when there are none or the file is unreadable: they can be made again. */
export async function loadTicketDiagrams(key: string): Promise<QuiboTicketDiagrams | null> {
  try {
    return QuiboTicketDiagramsSchema.parse(
      JSON.parse(await readFile(join(folder(), `${key}.json`), 'utf8'))
    )
  } catch {
    return null
  }
}

export async function saveTicketDiagrams(
  key: string,
  diagrams: QuiboTicketDiagrams
): Promise<void> {
  const file = join(folder(), `${key}.json`)
  const temporary = `${file}.${randomUUID()}.tmp`
  await mkdir(folder(), { recursive: true })
  try {
    await writeFile(temporary, JSON.stringify(scrubDeep(diagrams, Infinity)), { mode: 0o600 })
    await rename(temporary, file)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}
