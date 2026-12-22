import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The connection saved before organisations had their own; older builds and clients still use it. */
export const SHARED_SLOT = 'workspace'

/** SHARED_SLOT or an organisation id. Each slot holds one connection, token and mapping file. */
export type NotionSlot = string

export function notionOrganisationsDir(): string {
  return join(homedir(), '.orca', 'quibo-notion')
}

function slotDir(slot: NotionSlot): string {
  if (slot === SHARED_SLOT) {
    return join(homedir(), '.orca')
  }
  // The id becomes a folder name.
  if (!/^org-[a-f0-9-]+$/.test(slot)) {
    throw new Error('That is not an organisation id.')
  }
  return join(notionOrganisationsDir(), slot)
}

export async function makeSlotDir(slot: NotionSlot): Promise<void> {
  await mkdir(slotDir(slot), {
    recursive: true,
    ...(slot === SHARED_SLOT ? {} : { mode: 0o700 })
  })
}

export function connectionPath(slot: NotionSlot): string {
  return join(slotDir(slot), 'notion-connection.json')
}

export function tokenPath(slot: NotionSlot): string {
  return join(slotDir(slot), 'notion-token.enc')
}

export function mappingsPath(slot: NotionSlot): string {
  return join(slotDir(slot), 'notion-task-mappings.json')
}

export function boardTicketsPath(slot: NotionSlot): string {
  return join(slotDir(slot), 'quibo-board-tickets.json')
}
