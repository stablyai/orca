// @protected-copy: drawn inside the security-surface setup dialog
// After a disconnect: what only an admin of the company can still delete.
import React from 'react'
import { TeamsIcon } from '@/components/icons/TeamsIcon'
import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import { ConnectorSetupHeader } from '../connectors/connector-connect-parts'
import { ConnectorSetupDialog, useSetupStepAside } from '../connectors/connector-setup-surface'
import { TeamsAdminMessage } from './TeamsSetupParts'

const TEAMS = { id: 'teams', Icon: TeamsIcon } as const

export function TeamsLeftoverDialog({
  bot: { name },
  adminUrl,
  domain,
  onClose
}: {
  bot: Bot
  adminUrl: string
  domain: string | undefined
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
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
        title={t('bots.teams.left.title', '{{name}} is disconnected', { name })}
        intro={
          domain
            ? t('bots.teams.left.from', 'from {{company}}', { company: domain })
            : 'Microsoft Teams'
        }
      />
      <div className="space-y-4">
        <p className="text-sm">
          {domain
            ? t(
                'bots.teams.left.entries',
                'It no longer answers. Two entries are left that only an admin of {{company}} can delete.',
                { company: domain }
              )
            : t(
                'bots.teams.left.entriesUnnamed',
                'It no longer answers. Two entries are left that only an admin of your company can delete.'
              )}
        </p>
        <TeamsAdminMessage
          link={adminUrl}
          text={(link) =>
            t(
              'bots.teams.left.message',
              'The assistant {{name}} is no longer in use in Microsoft Teams.\nPlease delete it in the Teams admin center, under Manage apps, and its identity in Microsoft Entra: {{link}}',
              { name, link }
            )
          }
        />
        <DialogFooter>
          <Button variant="ghost" autoFocus onClick={onClose}>
            {t('bots.teams.setup.close', 'Close')}
          </Button>
        </DialogFooter>
      </div>
    </ConnectorSetupDialog>
  )
}
