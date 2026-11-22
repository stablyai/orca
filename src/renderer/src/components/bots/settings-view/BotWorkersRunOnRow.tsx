// "Workers run on" beside "Bot runs on": the workspaces a bot starts run on its own computer, or on
// Orca Cloud when a task asks for it (`--on cloud`). Delegation is per task, never a bot setting.
import React from 'react'
import { Layers } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { ORCA_CLOUD_LABEL } from '@/components/new-workspace/run-target/run-target-options'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { useCloudBotsAccess } from '../../cloud-bots/use-cloud-bots-access'
import { SettingsInsetRow } from './BotSettingsRows'

export function BotWorkersRunOnRow({
  bot,
  computer
}: {
  bot: { hostId: ExecutionHostId }
  /** The bot's computer, as the Bot runs on row names it. */
  computer: string
}): React.JSX.Element {
  const t = useTranslate()
  // Orca Cloud needs the team's `cloud.bots` and a computer that can hand work to it: this one.
  // A paired computer says so for itself once it reports the capability.
  const cloud = useCloudBotsAccess() === 'create' && bot.hostId === LOCAL_EXECUTION_HOST_ID
  return (
    <SettingsInsetRow
      icon={<Layers />}
      title={t('bots.settingsView.workersRunOn', 'Workers run on')}
      value={cloud ? null : computer}
      detail={
        cloud
          ? t(
              'bots.settingsView.workersRunOnCloud',
              '{{computer}}, or {{cloud}} when a task asks for it',
              { computer, cloud: ORCA_CLOUD_LABEL }
            )
          : undefined
      }
      wrapDetail
    />
  )
}
