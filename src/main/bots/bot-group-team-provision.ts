import { botGroupTemplate, validateBotGroupTemplate } from '../../shared/bots/bot-group-templates'
import type {
  BotGroupTeam,
  BotGroupTeamCreateParams
} from '../../shared/bots/bot-group-team-schema'
import { resolveBotGroupTeamCreate } from './bot-group-team-create-input'
import type {
  BotGroupTeamCreateResult,
  BotGroupTeamProvisionDeps
} from './bot-group-team-provision-types'
import { orderedTeamBotIds, sameBotOrder, teamMemberDefinition } from './bot-group-team-roster'

export type {
  BotGroupTeamCreateBotInput,
  BotGroupTeamCreateResult,
  BotGroupTeamProvisionDeps
} from './bot-group-team-provision-types'

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 2000)
}

function withoutError<T extends { error?: string }>(entry: T): Omit<T, 'error'> {
  const { error: _error, ...rest } = entry
  return rest
}

function withoutRoomThread<T extends { threadId?: string; error?: string }>(
  room: T
): Omit<T, 'threadId' | 'error'> {
  const { threadId: _threadId, error: _error, ...rest } = room
  return rest
}

function saveTeam(
  deps: BotGroupTeamProvisionDeps,
  team: BotGroupTeam,
  changes: Partial<BotGroupTeam> = {}
): BotGroupTeam {
  const saved: BotGroupTeam = { ...team, ...changes, updatedAt: deps.now() }
  deps.store.put(saved)
  deps.notify()
  return saved
}

function result(deps: BotGroupTeamProvisionDeps, team: BotGroupTeam): BotGroupTeamCreateResult {
  return {
    team,
    group: team.mainGroupId ? deps.readGroup(team.mainGroupId) : null
  }
}

export async function createBotGroupTeam(
  deps: BotGroupTeamProvisionDeps,
  input: BotGroupTeamCreateParams
): Promise<BotGroupTeamCreateResult> {
  const existing = deps.store.byRequestId(input.clientRequestId)
  if (existing) {
    return result(deps, existing)
  }
  const template = botGroupTemplate(input.templateId, input.templateVersion)
  if (!template) {
    throw new Error('This team template version is not available. Update Orca and try again.')
  }
  const resolved = resolveBotGroupTeamCreate(input, template)
  const now = deps.now()
  const team: BotGroupTeam = {
    id: deps.newId(),
    requestId: input.clientRequestId,
    templateId: template.id,
    templateVersion: template.version,
    name: resolved.name,
    status: 'provisioning',
    createdAt: now,
    updatedAt: now,
    groupIds: [],
    members: resolved.members,
    rooms: resolved.rooms
  }
  const inserted = deps.store.insert(team)
  deps.notify()
  if (!inserted.inserted) {
    const current = await deps.serializeTeam(inserted.team.id, async () => {
      const latest = deps.store.get(inserted.team.id)
      return latest.status === 'ready' ? latest : provisionBotGroupTeam(deps, latest)
    })
    return result(deps, current)
  }
  const provisioned = await deps.serializeTeam(team.id, () => provisionBotGroupTeam(deps, team))
  return result(deps, provisioned)
}

export async function retryBotGroupTeam(
  deps: BotGroupTeamProvisionDeps,
  teamId: string
): Promise<BotGroupTeamCreateResult> {
  const team = await deps.serializeTeam(teamId, async () => {
    const current = deps.store.get(teamId)
    return current.status === 'ready' ? current : provisionBotGroupTeam(deps, current)
  })
  return result(deps, team)
}

async function provisionBotGroupTeam(
  deps: BotGroupTeamProvisionDeps,
  initial: BotGroupTeam
): Promise<BotGroupTeam> {
  const template = botGroupTemplate(initial.templateId, initial.templateVersion)
  if (!template) {
    throw new Error('This team template version is not available. Update Orca and try again.')
  }
  validateBotGroupTemplate(template)

  let team = saveTeam(deps, initial, {
    status: 'provisioning',
    lastError: undefined
  })

  for (const member of team.members) {
    if (member.status === 'created' || member.status === 'skipped') {
      continue
    }
    const definition = teamMemberDefinition(template, member)
    if (!definition) {
      team = saveTeam(deps, team, {
        status: 'failed',
        lastError: {
          step: 'bot',
          key: member.key,
          message: 'This team template no longer contains the member.'
        }
      })
      return team
    }
    try {
      const bot = await deps.createBot({
        teamName: team.name,
        teamLine: template.line,
        member: definition,
        name: member.botName
      })
      team = saveTeam(deps, team, {
        members: team.members.map((entry) =>
          entry.key === member.key
            ? {
                ...withoutError(entry),
                botId: bot.id,
                botName: bot.name,
                status: 'created'
              }
            : entry
        )
      })
    } catch (error) {
      const required = definition.required !== false
      team = saveTeam(deps, team, {
        status: required ? 'failed' : 'provisioning',
        members: team.members.map((entry) =>
          entry.key === member.key ? { ...entry, status: 'failed', error: errorText(error) } : entry
        ),
        lastError: { step: 'bot', key: member.key, message: errorText(error) }
      })
      if (required) {
        return team
      }
    }
  }

  const botIds = orderedTeamBotIds(team, template)
  if (team.mainGroupId && deps.groupMemberIds(team.mainGroupId) === null) {
    team = saveTeam(deps, team, {
      mainGroupId: undefined,
      groupIds: [],
      rooms: team.rooms.map((room, index) =>
        index === 0
          ? { key: room.key, name: room.name, status: 'pending' }
          : { key: room.key, name: room.name, status: 'pending' }
      )
    })
  }

  if (!team.mainGroupId) {
    try {
      const group = await deps.createGroup({ name: team.name, botIds })
      team = saveTeam(deps, team, {
        mainGroupId: group.id,
        groupIds: [group.id],
        rooms: team.rooms.map((room, index) =>
          index === 0 ? { ...withoutError(room), status: 'created' } : room
        )
      })
    } catch (error) {
      return saveTeam(deps, team, {
        status: 'partial',
        lastError: { step: 'group', message: errorText(error) }
      })
    }
  } else {
    const currentIds = deps.groupMemberIds(team.mainGroupId)
    if (currentIds === null) {
      return saveTeam(deps, team, {
        status: 'partial',
        lastError: { step: 'group', message: 'The team group no longer exists.' }
      })
    }
    if (!sameBotOrder(currentIds, botIds)) {
      try {
        await deps.updateGroup({ groupId: team.mainGroupId, botIds })
      } catch (error) {
        return saveTeam(deps, team, {
          status: 'partial',
          lastError: { step: 'group', message: errorText(error) }
        })
      }
    }
    if (team.rooms[0]?.status !== 'created') {
      team = saveTeam(deps, team, {
        rooms: team.rooms.map((room, index) =>
          index === 0 ? { ...withoutError(room), status: 'created' } : room
        )
      })
    }
  }

  for (const [index, room] of team.rooms.entries()) {
    if (index === 0 || room.status === 'created') {
      continue
    }
    const definition = template.rooms.find((entry) => entry.key === room.key)
    if (!definition) {
      team = saveTeam(deps, team, {
        rooms: team.rooms.map((entry) =>
          entry.key === room.key
            ? { ...entry, status: 'failed', error: 'This room is no longer in the template.' }
            : entry
        )
      })
      continue
    }
    const groupId = team.mainGroupId
    if (!groupId) {
      continue
    }
    let threadId = room.threadId
    if (threadId && !deps.groupThreadIds(groupId)?.includes(threadId)) {
      threadId = undefined
      team = saveTeam(deps, team, {
        rooms: team.rooms.map((entry) =>
          entry.key === room.key ? { ...withoutRoomThread(entry), status: 'pending' } : entry
        )
      })
    }
    try {
      if (!threadId) {
        threadId = (await deps.createRoom(groupId)).threadId
        team = saveTeam(deps, team, {
          rooms: team.rooms.map((entry) =>
            entry.key === room.key ? { ...withoutError(entry), threadId, status: 'pending' } : entry
          )
        })
      }
      await deps.renameRoom({
        groupId,
        threadId,
        title: room.name ?? definition.name
      })
      team = saveTeam(deps, team, {
        rooms: team.rooms.map((entry) =>
          entry.key === room.key ? { ...withoutError(entry), threadId, status: 'created' } : entry
        )
      })
    } catch (error) {
      team = saveTeam(deps, team, {
        rooms: team.rooms.map((entry) =>
          entry.key === room.key
            ? {
                ...entry,
                ...(threadId ? { threadId } : {}),
                status: 'failed',
                error: errorText(error)
              }
            : entry
        ),
        lastError: { step: 'room', key: room.key, message: errorText(error) }
      })
    }
  }

  const membersReady = team.members.every(
    (member) => member.status === 'created' || member.status === 'skipped'
  )
  const roomsReady = team.rooms.every((room) => room.status === 'created')
  if (team.mainGroupId && membersReady && roomsReady) {
    return saveTeam(deps, team, { status: 'ready', lastError: undefined })
  }
  return saveTeam(deps, team, {
    status: 'partial',
    lastError:
      team.lastError ??
      ({
        step: 'group',
        message: 'The team has not finished provisioning.'
      } as const)
  })
}
