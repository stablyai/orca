// A new bot's record before its home exists: its id, defaults, and what an import made it from.
import { randomUUID } from 'node:crypto'
import { randomMascotAvatar } from '../../../shared/bot-avatar'
import type { Bot } from '../../../shared/bot-types'
import type { BotImportedFrom } from '../../../shared/bots/create/bot-import'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { BotCreateParams } from '../../../shared/rpc-contract/bots-params'
import { freeBotName } from './bot-free-name'

/** What a new bot keeps of the import it was made by; the reply itself goes in its home. */
function importedFrom({
  reply,
  ...from
}: NonNullable<BotCreateParams['importFrom']>): BotImportedFrom {
  return { ...from, ...(reply?.trim() ? { reply: true } : {}) }
}

export function newBotRecord(
  input: BotCreateParams,
  now: number,
  bots: readonly Pick<Bot, 'id' | 'name'>[] = []
): Omit<Bot, 'folder' | 'folderWorkspaceId'> {
  const avatar = input.avatar === undefined ? randomMascotAvatar(null) : input.avatar
  return {
    id: randomUUID(),
    name: freeBotName(bots, input.name, avatar),
    hostId: LOCAL_EXECUTION_HOST_ID,
    agent: input.agent ?? 'claude',
    ...(input.launch ? { launch: input.launch } : {}),
    ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
    avatar,
    ...(input.avatarColor ? { avatarColor: input.avatarColor } : {}),
    ...(input.avatarOutfit ? { avatarOutfit: input.avatarOutfit } : {}),
    ...(input.projectId ? { projectId: input.projectId } : {}),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    chatSessionId: null,
    firstRun: true,
    ...(input.importFrom ? { importedFrom: importedFrom(input.importFrom) } : {}),
    linear: null,
    github: null,
    createdAt: now,
    updatedAt: now
  }
}
