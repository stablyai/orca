import {
  validateBotGroupTemplate,
  type BotGroupTemplate
} from '../../shared/bots/bot-group-templates'
import type {
  BotGroupTeam,
  BotGroupTeamCreateParams,
  BotGroupTeamMember,
  BotGroupTeamRoom
} from '../../shared/bots/bot-group-team-schema'

export function resolveBotGroupTeamCreate(
  input: BotGroupTeamCreateParams,
  template: BotGroupTemplate
): Pick<BotGroupTeam, 'name' | 'members' | 'rooms'> {
  validateBotGroupTemplate(template)
  const memberOverrides = input.members ?? []
  if (new Set(memberOverrides.map((member) => member.key)).size !== memberOverrides.length) {
    throw new Error('A member can be changed only once.')
  }
  const roomOverrides = input.rooms ?? []
  if (new Set(roomOverrides.map((room) => room.key)).size !== roomOverrides.length) {
    throw new Error('A room can be changed only once.')
  }
  const memberKeys = new Set(template.members.map((member) => member.key))
  const unknownMember = memberOverrides.find((member) => !memberKeys.has(member.key))
  if (unknownMember) {
    throw new Error(`Unknown team member “${unknownMember.key}”.`)
  }
  const roomKeys = new Set(template.rooms.map((room) => room.key))
  const unknownRoom = roomOverrides.find((room) => !roomKeys.has(room.key))
  if (unknownRoom) {
    throw new Error(`Unknown team room “${unknownRoom.key}”.`)
  }
  const mainRoomKey = template.rooms[0]?.key
  if (roomOverrides.some((room) => room.key === mainRoomKey)) {
    throw new Error('The main room cannot be turned off.')
  }

  const members = template.members.map((member): BotGroupTeamMember => {
    const override = memberOverrides.find((entry) => entry.key === member.key)
    const required = member.required !== false
    if (required && override?.enabled === false) {
      throw new Error(`“${member.defaultName}” is required and cannot be removed.`)
    }
    return {
      key: member.key,
      botTemplateId: member.botTemplateId,
      botName: override?.name ?? member.defaultName,
      status: override?.enabled === false ? 'skipped' : 'pending'
    }
  })

  const rooms = template.rooms.flatMap((room): BotGroupTeamRoom[] => {
    const override = roomOverrides.find((entry) => entry.key === room.key)
    if (room.key !== mainRoomKey && override?.enabled === false) {
      return []
    }
    return [
      {
        key: room.key,
        name: override?.name ?? room.name,
        status: 'pending'
      }
    ]
  })
  if (rooms.length === 0) {
    throw new Error('A team needs at least one room.')
  }
  return { name: input.name, members, rooms }
}
