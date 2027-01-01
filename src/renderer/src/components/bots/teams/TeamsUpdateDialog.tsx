// @protected-copy: drawn inside the security-surface setup dialog
// Teams shows an app's new name, and takes files for it, only once an admin of the company uploads its file again.
import React from 'react'
import { TeamsIcon } from '@/components/icons/TeamsIcon'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { botTeamsCompanies, type Bot } from '#shared/bot-types'
import { ConnectorSetupHeader } from '../connectors/connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connectors/connector-setup-surface'
import { teamsAddAgainNote, teamsFilesUpdateNote } from './bot-teams-copy'
import { TeamsAdminMessage, TeamsSaveFileButton } from './TeamsSetupParts'

const TEAMS = { id: 'teams', Icon: TeamsIcon } as const

export function TeamsUpdateDialog({
  bot,
  companyId,
  oldName,
  files,
  onClose
}: {
  bot: Bot
  companyId: string
  oldName: boolean
  files: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { name } = bot
  const domain = botTeamsCompanies(bot).find((link) => link.companyId === companyId)?.domain
  return (
    <ConnectorSetupDialog
      open
      onOpenChange={(open) => (open ? undefined : onClose())}
      aside={useSetupStepAside()}
      connector={TEAMS}
      service="Microsoft Teams"
      botName={name}
      waiting={false}
    >
      <ConnectorSetupHeader
        connector={TEAMS}
        title={t('bots.teams.update.title', 'Update {{name}} in Teams', { name })}
        intro={
          domain
            ? t('bots.teams.done.at', 'at {{company}}', { company: domain })
            : 'Microsoft Teams'
        }
      />
      <div className="space-y-4">
        {oldName ? (
          <p className="text-sm">
            {t(
              'bots.teams.update.how',
              'Teams still shows the old name. Your Teams admin updates it with this file.'
            )}
          </p>
        ) : null}
        <TeamsAdminMessage
          text={() =>
            [
              t(
                'bots.teams.update.message',
                'Please update the assistant {{name}} in the Teams admin center: open it under Manage apps, choose Upload file, and pick the attached file.',
                { name }
              ),
              ...(files ? [teamsFilesUpdateNote(name)] : [])
            ].join('\n')
          }
        />
        <p className="text-sm text-muted-foreground">{teamsAddAgainNote(name)}</p>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('bots.teams.setup.close', 'Close')}
          </Button>
          <TeamsSaveFileButton bot={bot} companyId={companyId} />
        </DialogFooter>
      </div>
    </ConnectorSetupDialog>
  )
}
