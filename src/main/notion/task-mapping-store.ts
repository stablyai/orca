import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import {
  normalizeNotionTaskMappings,
  normalizeNotionTaskSource,
  type NotionSetTaskMappingArgs,
  type NotionSetTaskMappingResult,
  type NotionTaskMappings
} from '../../shared/notion/notion-task-source'
import {
  inCredentialFileOrder,
  replaceCredentialMetadataFile
} from '../credentials/credential-file-io'
import { makeSlotDir, mappingsPath, SHARED_SLOT, type NotionSlot } from './notion-slot'

// Kept beside the connection rather than on the repo record, and kept across disconnects.
export async function readNotionTaskMappings(
  slot: NotionSlot = SHARED_SLOT
): Promise<NotionTaskMappings> {
  let raw: string
  try {
    raw = await readFile(mappingsPath(slot), 'utf-8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { default: null, repos: {} }
    }
    throw error
  }
  try {
    return normalizeNotionTaskMappings(JSON.parse(raw))
  } catch {
    // Throwing keeps the next save from silently replacing every mapping with one.
    throw new Error(`Notion task mappings are unreadable. Fix or delete ${mappingsPath(slot)}.`)
  }
}

async function writeMappings(slot: NotionSlot, mappings: NotionTaskMappings): Promise<void> {
  await makeSlotDir(slot)
  await replaceCredentialMetadataFile(
    mappingsPath(slot),
    JSON.stringify({ version: 1, ...mappings }, null, 2)
  )
}

/** Throws when the shared mappings are unreadable or the copy does not read back the same. */
export async function copySharedMappings(slot: NotionSlot): Promise<void> {
  await inCredentialFileOrder(mappingsPath(SHARED_SLOT), async () => {
    const mappings = await readNotionTaskMappings()
    await writeMappings(slot, mappings)
    if (!isDeepStrictEqual(await readNotionTaskMappings(slot), mappings)) {
      throw new Error('The copied Notion mappings could not be read back.')
    }
  })
}

export async function setNotionTaskMapping(
  args: NotionSetTaskMappingArgs,
  slot: NotionSlot = SHARED_SLOT
): Promise<NotionSetTaskMappingResult> {
  const source = normalizeNotionTaskSource(args.mapping)
  if (source === undefined) {
    return { ok: false, error: 'That Notion database mapping is not valid.' }
  }
  return inCredentialFileOrder(mappingsPath(slot), async () => {
    try {
      const current = await readNotionTaskMappings(slot)
      const { repoId } = args
      const repos = Object.fromEntries(
        Object.entries(current.repos).filter(([id]) => id !== repoId)
      )
      const mappings: NotionTaskMappings =
        repoId === null
          ? { default: source, repos: current.repos }
          : { default: current.default, repos: source ? { ...repos, [repoId]: source } : repos }
      await writeMappings(slot, mappings)
      return { ok: true, mappings }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Could not save the Notion mapping.'
      }
    }
  })
}
