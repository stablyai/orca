import {
  listBotSidebarFolders,
  type BotSidebarFolder,
  type BotSidebarFolderState
} from '../../shared/bots/bot-sidebar-folders'
import { getPresentNonBlankStringFlag, getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots } from './bot'

type FolderListing = { botSidebarFolders: BotSidebarFolderState }
type FolderResult = FolderListing & { folder: BotSidebarFolder }

function formatFolder(folder: BotSidebarFolder): string {
  return `${folder.name}  id: ${folder.id}`
}

function formatFolderListing({ folders, placements }: BotSidebarFolderState): string {
  const entries = new Map<string | null, string[]>()
  for (const [entryKey, folderId] of Object.entries(placements)) {
    if (folderId === undefined) {
      continue
    }
    const placed = entries.get(folderId) ?? []
    placed.push(entryKey)
    entries.set(folderId, placed)
  }
  const rows = listBotSidebarFolders(folders).flatMap(({ folder, depth }) => {
    const indent = '  '.repeat(depth)
    return [
      `${indent}${formatFolder(folder)}`,
      ...(entries.get(folder.id) ?? []).map((entryKey) => `${indent}  ${entryKey}`)
    ]
  })
  const root = entries.get(null) ?? []
  if (root.length) {
    rows.push('At sidebar root', ...root.map((entryKey) => `  ${entryKey}`))
  }
  return rows.join('\n') || 'No Bot sidebar folders.'
}

export const BOT_FOLDER_HANDLERS: Record<string, CommandHandler> = {
  'bot folder list': async ({ client, json }) => {
    const result = await callBots<FolderListing>(client, 'bots.folders.list')
    printResult(result, json, ({ botSidebarFolders }) => formatFolderListing(botSidebarFolders))
  },
  'bot folder create': async ({ flags, client, json }) => {
    const name = getRequiredStringFlag(flags, 'name')
    const parentId = getPresentNonBlankStringFlag(flags, 'parent')
    const result = await callBots<FolderResult>(client, 'bots.folders.create', { name, parentId })
    printResult(result, json, ({ folder }) => `Created ${formatFolder(folder)}`)
  },
  'bot folder rename': async ({ flags, client, json }) => {
    const folderId = getRequiredStringFlag(flags, 'folder')
    const name = getRequiredStringFlag(flags, 'name')
    const result = await callBots<FolderResult>(client, 'bots.folders.rename', { folderId, name })
    printResult(result, json, ({ folder }) => `Renamed ${formatFolder(folder)}`)
  },
  'bot folder move': async ({ flags, client, json }) => {
    const folderId = getRequiredStringFlag(flags, 'folder')
    const parent = getPresentNonBlankStringFlag(flags, 'parent')
    const root = flags.get('root') === true
    if ((parent !== undefined) === root) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass either --parent <folder-id> or --root.'
      )
    }
    const parentId = parent ?? null
    const result = await callBots<FolderResult>(client, 'bots.folders.move', { folderId, parentId })
    printResult(
      result,
      json,
      ({ folder }) => `Moved ${formatFolder(folder)} to ${folder.parentId ?? 'the sidebar root'}.`
    )
  },
  'bot folder place': async ({ flags, client, json }) => {
    const entryKey = getRequiredStringFlag(flags, 'entry')
    const folderId = getPresentNonBlankStringFlag(flags, 'folder')
    const root = flags.get('root') === true
    const automatic = flags.get('automatic') === true
    if ([folderId !== undefined, root, automatic].filter(Boolean).length !== 1) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Pass one of --folder <folder-id>, --root, or --automatic.'
      )
    }
    const result = await callBots<FolderListing & { entryKey: string; folderId?: string | null }>(
      client,
      'bots.folders.place',
      { entryKey, ...(automatic ? {} : { folderId: root ? null : folderId }) }
    )
    printResult(result, json, (value) =>
      value.folderId === undefined
        ? `Restored automatic placement for ${value.entryKey}.`
        : `Placed ${value.entryKey} in ${value.folderId ?? 'the sidebar root'}.`
    )
  },
  'bot folder delete': async ({ flags, client, json }) => {
    const folderId = getRequiredStringFlag(flags, 'folder')
    const result = await callBots<FolderListing & { deleted: boolean }>(
      client,
      'bots.folders.delete',
      { folderId }
    )
    printResult(result, json, ({ deleted }) =>
      deleted ? `Deleted folder ${folderId}.` : `Folder ${folderId} is already absent.`
    )
  }
}
