// A room's canvas: one Markdown file in the group's home that its owner edits as a tab and its
// members through the CLI.
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import {
  BOT_GROUP_ROOM_LIMITS,
  type BotGroupCanvas
} from '../../../shared/bots/groups/bot-group-room-marks'
import { InvalidArgumentError } from '../../runtime/rpc/core'
import { botsRootFolder, localBotHomeFilesystem } from '../workspaces/bot-home'
import { resolveBotGroupHomeFolder } from '../workspaces/bot-home-workspace'
import { botGroupRoomTitle } from './bot-group-member-chat-names'
import type { BotGroupPlace } from './bot-group-room-posts'
import type { BotGroupRuntime } from './bot-group-runtime'

/** One file per room; a thread's is named by its id, which a rename keeps. */
export function groupCanvasFile(threadId: string | undefined): string {
  return threadId
    ? `canvas-${threadId
        .replace(/^bot-group-thread-/, '')
        .replace(/[^A-Za-z0-9]/g, '')
        .slice(0, 12)}.md`
    : 'canvas.md'
}

const revisionOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12)

function canvasPath(groups: BotGroupRuntime, place: BotGroupPlace): string {
  // Refuses a thread that is no longer in the group.
  const group = groups.store.room(place.groupId, place.threadId)
  const home = resolveBotGroupHomeFolder(botsRootFolder(), group.folder)
  if (!home) {
    throw new Error('This group’s folder could not be found.')
  }
  return join(home, groupCanvasFile(place.threadId))
}

async function read(groups: BotGroupRuntime, place: BotGroupPlace): Promise<BotGroupCanvas> {
  const path = canvasPath(groups, place)
  const text = await localBotHomeFilesystem.readText(path)
  if (text === null && !(await localBotHomeFilesystem.fileMissing(path))) {
    throw new Error('This room’s canvas could not be read.')
  }
  return { path, text: text ?? '', revision: text === null ? null : revisionOf(text) }
}

export function readGroupCanvas(
  groups: BotGroupRuntime,
  place: BotGroupPlace,
  create = false
): Promise<BotGroupCanvas> {
  return runKeyedSerializedOperation(groups.queues, place.groupId, async () => {
    const canvas = await read(groups, place)
    if (canvas.revision !== null || !create) {
      return canvas
    }
    const title = botGroupRoomTitle(groups.store.get(place.groupId), place.threadId)
    await localBotHomeFilesystem.writeText(canvas.path, `# ${title}\n`, { exclusive: true })
    return read(groups, place)
  })
}

/** Replaces the canvas the caller read, or adds to its end; never over words it hasn't seen. */
export function writeGroupCanvas(
  groups: BotGroupRuntime,
  place: BotGroupPlace,
  input: { text: string; revision?: string; append?: boolean }
): Promise<BotGroupCanvas> {
  return runKeyedSerializedOperation(groups.queues, place.groupId, async () => {
    const current = await read(groups, place)
    if (!input.append && current.revision !== (input.revision ?? null)) {
      throw new InvalidArgumentError(
        current.revision === null
          ? 'This canvas no longer exists. Write it again without a revision.'
          : 'The canvas has words you have not read. Read it again, then write with the revision it prints.'
      )
    }
    const gap = current.text && !current.text.endsWith('\n') ? '\n' : ''
    const text = input.append ? `${current.text}${gap}${input.text}\n` : input.text
    if (text.length > BOT_GROUP_ROOM_LIMITS.canvas) {
      throw new InvalidArgumentError(
        `A canvas holds up to ${BOT_GROUP_ROOM_LIMITS.canvas} characters.`
      )
    }
    const wrote =
      current.revision === null
        ? await localBotHomeFilesystem.writeText(current.path, text, { exclusive: true })
        : await localBotHomeFilesystem.replaceText(current.path, current.text, text)
    if (!wrote) {
      throw new InvalidArgumentError('The canvas changed while you were writing. Read it again.')
    }
    return read(groups, place)
  })
}
