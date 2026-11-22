// The team "Block bot merges" switch (DESIGN 7.7): every member sees it, org admins change it. It
// stops every bot merge in the team and never affects PR opening.
import React from 'react'
import { GitMerge } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { canManageActiveTeam } from '@/lib/orca-cloud/orca-cloud-team-role'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import { useCloudBotActionRunner } from './use-cloud-bot-run-actions'
import { useCloudBotsQuery } from './use-cloud-bots-query'

export function CloudBotOrgSettingsView({
  blocked,
  admin,
  busy,
  onChange
}: {
  /** null while loading. */
  blocked: boolean | null
  admin: boolean
  busy?: boolean
  onChange: (blocked: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('cloudBots.org.blockMerges', 'Block bot merges')
  return (
    <SettingsInsetGroup title={t('cloudBots.org.title', 'Team')}>
      <SettingsInsetRow
        icon={<GitMerge />}
        title={label}
        detail={
          admin
            ? t(
                'cloudBots.org.blockMergesDetail',
                'No bot merges a PR while on. Bots still open PRs.'
              )
            : t('cloudBots.org.blockMergesMember', 'Team admins change this.')
        }
        end={
          blocked === null ? (
            <Skeleton className="h-5 w-9 rounded-full" />
          ) : (
            <Switch
              aria-label={label}
              checked={blocked}
              disabled={!admin || busy}
              onCheckedChange={onChange}
            />
          )
        }
      />
    </SettingsInsetGroup>
  )
}

export function CloudBotOrgSettings(): React.JSX.Element | null {
  const admin = useAppStore((state) => canManageActiveTeam(state.orcaProfileAuthStatus))
  const settings = useCloudBotsQuery('getOrgSettings', {})
  const runner = useCloudBotActionRunner(settings.reload)
  if (settings.state === 'error') {
    // Older connectors have no read; the switch shows once they do.
    return null
  }
  return (
    <CloudBotOrgSettingsView
      blocked={settings.state === 'ready' ? settings.value.settings.blockBotMerges : null}
      admin={admin}
      busy={runner.pending.has('org')}
      onChange={(blockBotMerges) =>
        void runner.run('org', 'putOrgSettings', (requestId) => ({
          body: { v: 1, requestId, blockBotMerges }
        }))
      }
    />
  )
}
