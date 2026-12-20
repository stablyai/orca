import { mkdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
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

// Kept beside the connection rather than on the repo record, and kept across disconnects.
function getMappingsPath(): string {
  return join(homedir(), '.orca', 'notion-task-mappings.json')
}

export async function readNotionTaskMappings(): Promise<NotionTaskMappings> {
  let raw: string
  try {
    raw = await readFile(getMappingsPath(), 'utf-8')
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
    throw new Error(`Notion task mappings are unreadable. Fix or delete ${getMappingsPath()}.`)
  }
}

export async function setNotionTaskMapping(
  args: NotionSetTaskMappingArgs
): Promise<NotionSetTaskMappingResult> {
  const source = normalizeNotionTaskSource(args.mapping)
  if (source === undefined) {
    return { ok: false, error: 'That Notion database mapping is not valid.' }
  }
  const path = getMappingsPath()
  return inCredentialFileOrder(path, async () => {
    try {
      const current = await readNotionTaskMappings()
      const { repoId } = args
      const repos = Object.fromEntries(
        Object.entries(current.repos).filter(([id]) => id !== repoId)
      )
      const mappings: NotionTaskMappings =
        repoId === null
          ? { default: source, repos: current.repos }
          : { default: current.default, repos: source ? { ...repos, [repoId]: source } : repos }
      await mkdir(join(homedir(), '.orca'), { recursive: true })
      await replaceCredentialMetadataFile(
        path,
        JSON.stringify({ version: 1, ...mappings }, null, 2)
      )
      return { ok: true, mappings }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : 'Could not save the Notion mapping.'
      }
    }
  })
}
