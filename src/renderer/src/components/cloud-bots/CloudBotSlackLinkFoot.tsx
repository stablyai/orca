// Under a cloud bot's Slack section: a Slack request only counts from someone whose Slack account is
// linked to their Orca account (the connector matches the Slack person to an Orca team member that
// way), so say where everyone links it, with a way there for the person reading.
import { appStoreActions } from '@/store/actions'
import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { closeCloudBotPage } from './cloud-bot-page-open'

export function CloudBotSlackLinkFoot(): React.JSX.Element {
  const t = useTranslate()
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const openSettingsPage = appStoreActions.openSettingsPage
  return (
    <span>
      {t(
        'cloudBots.slack.linkFoot',
        'It answers people who linked their Slack account in Orca, under Settings › Orca account › Linked accounts.'
      )}{' '}
      <Button
        type="button"
        variant="link"
        size="inlineInherit"
        onClick={() => {
          // The bot's page is a dialog over everything; Settings opens under it otherwise.
          closeCloudBotPage()
          openSettingsTarget({ pane: 'orca-account', repoId: null })
          openSettingsPage()
        }}
      >
        {t('cloudBots.slack.linkYours', 'Link yours')}
      </Button>
    </span>
  )
}
