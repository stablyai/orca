// What a company's page says over its sections: what is left to do, an old name, and teams it can't read.
import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { ConnectorBotTeamsCompany } from '#shared/connector-bot-teams-contract'
import { BotConnectorNotes, type BotConnectorNote } from '../connectors/BotConnectorNotes'
import { teamsAddAgainNote } from './bot-teams-copy'

/** One line per team Microsoft last refused, said without a word about the others. */
function useUnreadableTeams(
  name: string,
  teams: ConnectorBotTeamsCompany['unreadableTeams']
): BotConnectorNote[] {
  const t = useTranslate()
  const named = (teams ?? []).filter((team) => team.name !== undefined)
  const lines = named.map(({ id, name: team }) => ({
    key: `unreadable ${id}`,
    text: t(
      'bots.teams.unreadable.team',
      '{{name}} can’t read earlier messages in {{team}}. A team owner can fix it: remove {{name}} from the team and add it again.',
      { name, team }
    )
  }))
  return named.length < (teams?.length ?? 0)
    ? [
        ...lines,
        {
          key: 'unnamed',
          text: t(
            'bots.teams.unreadable.unnamed',
            '{{name}} can’t read earlier messages in a team. A team owner can fix it: remove {{name}} from the team and add it again.',
            { name }
          )
        }
      ]
    : lines
}

export function BotTeamsNotes({
  name,
  problem,
  ownerNote,
  oldName,
  onUpdated,
  unreadableTeams
}: {
  name: string
  problem: Omit<BotConnectorNote, 'key'> | null
  /** What the bot's owner has to do before it answers anybody. */
  ownerNote: Omit<BotConnectorNote, 'key'> | null
  /** Its button, while Teams shows an old name. */
  oldName: BotConnectorNote['button'] | null
  /** Set once Teams shows the new name; called when that was read. */
  onUpdated: (() => void) | null
  unreadableTeams: ConnectorBotTeamsCompany['unreadableTeams']
}): React.JSX.Element | null {
  const t = useTranslate()
  const unreadable = useUnreadableTeams(name, unreadableTeams)
  const notes: BotConnectorNote[] = [
    ...(problem ? [{ key: 'problem', ...problem }] : []),
    ...(ownerNote ? [{ key: 'owner', ...ownerNote }] : []),
    ...(oldName
      ? [
          {
            key: 'old-name',
            text: t('bots.teams.update.old', 'Teams still shows {{name}}’s old name or picture.', {
              name
            }),
            button: oldName
          }
        ]
      : []),
    ...(onUpdated
      ? [
          {
            key: 'updated',
            text: teamsAddAgainNote(name),
            button: { label: t('bots.teams.done.finish', 'Done'), onClick: onUpdated }
          }
        ]
      : []),
    ...unreadable
  ]
  return <BotConnectorNotes notes={notes} />
}
