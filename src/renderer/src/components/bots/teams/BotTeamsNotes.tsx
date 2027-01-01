// What a company's page says over its sections: what is left to do, an old name, and teams it can't read.
import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { ConnectorBotTeamsCompany } from '#shared/connector-bot-teams-contract'
import { BotConnectorSection } from '../connectors/bot-connector-people'
import { teamsAddAgainNote } from './bot-teams-copy'

type TeamsNote = { key: string; text: string; button?: { label: string; onClick: () => void } }

/** One line per team Microsoft last refused, said without a word about the others. */
function useUnreadableTeams(
  name: string,
  teams: ConnectorBotTeamsCompany['unreadableTeams']
): TeamsNote[] {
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
  filesUpdate,
  onUpdated,
  unreadableTeams
}: {
  name: string
  problem: Omit<TeamsNote, 'key'> | null
  /** What the bot's owner has to do before it answers anybody. */
  ownerNote: Omit<TeamsNote, 'key'> | null
  /** Its button, while Teams shows an old name. */
  oldName: TeamsNote['button'] | null
  /** The same button, while files in direct messages wait for it. */
  filesUpdate: TeamsNote['button'] | null
  /** Set once Teams shows the new name; called when that was read. */
  onUpdated: (() => void) | null
  unreadableTeams: ConnectorBotTeamsCompany['unreadableTeams']
}): React.JSX.Element | null {
  const t = useTranslate()
  const unreadable = useUnreadableTeams(name, unreadableTeams)
  const notes: TeamsNote[] = [
    ...(problem ? [{ key: 'problem', ...problem }] : []),
    ...(ownerNote ? [{ key: 'owner', ...ownerNote }] : []),
    ...(oldName
      ? [
          {
            key: 'old-name',
            text: t('bots.teams.update.old', 'Teams still shows {{name}}’s old name.', {
              name
            }),
            button: oldName
          }
        ]
      : []),
    ...(filesUpdate
      ? [
          {
            key: 'files',
            text: t('bots.teams.update.title', 'Update {{name}} in Teams', { name }),
            button: filesUpdate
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
  return notes.length === 0 ? null : (
    <>
      {notes.map(({ key, text, button }) => (
        <BotConnectorSection key={key}>
          <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{text}</p>
          {button ? (
            <Button size="xs" variant="outline" className="mt-2" onClick={button.onClick}>
              {button.label}
            </Button>
          ) : null}
        </BotConnectorSection>
      ))}
    </>
  )
}
