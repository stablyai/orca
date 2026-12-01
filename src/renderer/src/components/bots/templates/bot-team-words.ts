import type { Translate } from '@/i18n/use-translate'
import type {
  BotGroupTemplate,
  BotGroupTemplateMember,
  BotGroupTemplateRoom,
  BotGroupTeamCategory
} from '../../../../../shared/bots/bot-group-templates'
import { BOT_TEMPLATES } from '../../../../../shared/bots/bot-templates'

export function botTeamCategoryLabel(category: BotGroupTeamCategory, t: Translate): string {
  return t(`bots.teams.category.${category}`, category)
}

export function botTeamTemplateName(template: BotGroupTemplate, t: Translate): string {
  return t(`bots.teams.templates.${template.id}.name`, template.name)
}

export function botTeamTemplateLine(template: BotGroupTemplate, t: Translate): string {
  return t(`bots.teams.templates.${template.id}.line`, template.line)
}

export function botTeamMemberName(
  template: BotGroupTemplate,
  member: BotGroupTemplateMember,
  t: Translate
): string {
  return t(`bots.teams.templates.${template.id}.members.${member.key}.name`, member.defaultName)
}

export function botTeamMemberRole(
  template: BotGroupTemplate,
  member: BotGroupTemplateMember,
  t: Translate
): string {
  return t(`bots.teams.templates.${template.id}.members.${member.key}.role`, member.role)
}

export function botTeamRoomName(
  template: BotGroupTemplate,
  room: BotGroupTemplateRoom,
  t: Translate
): string {
  return t(`bots.teams.templates.${template.id}.rooms.${room.key}.name`, room.name)
}

export function botTeamRoomPurpose(
  template: BotGroupTemplate,
  room: BotGroupTemplateRoom,
  t: Translate
): string {
  return t(`bots.teams.templates.${template.id}.rooms.${room.key}.purpose`, room.purpose)
}

export function botTeamTemplateMatches(
  template: BotGroupTemplate,
  query: string,
  t: Translate
): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) {
    return true
  }
  const text = [
    template.name,
    template.line,
    botTeamTemplateName(template, t),
    botTeamTemplateLine(template, t),
    botTeamCategoryLabel(template.category, t),
    ...template.members.flatMap((member) => [
      member.defaultName,
      member.role,
      botTeamMemberName(template, member, t),
      botTeamMemberRole(template, member, t)
    ]),
    ...template.rooms.flatMap((room) => [
      room.name,
      room.purpose,
      botTeamRoomName(template, room, t),
      botTeamRoomPurpose(template, room, t)
    ])
  ]
    .join(' ')
    .toLowerCase()
  return words.every((word) => text.includes(word))
}

export function botTeamMemberSource(member: BotGroupTemplateMember) {
  return BOT_TEMPLATES.find((template) => template.id === member.botTemplateId) ?? null
}
