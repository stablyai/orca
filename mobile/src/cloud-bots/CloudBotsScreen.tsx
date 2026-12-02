import { useRouter } from 'expo-router'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  SettingsEmptyRow,
  SettingsScreen,
  SettingsSection
} from '../settings/settings-screen-frame'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useCloudEnrollment } from '../cloud/use-cloud-workspaces'
import { cloudBotsFailureOf } from './cloud-bots-gateway'
import {
  botStateLabel,
  capabilityLine,
  failureMessage,
  failureState,
  runPhaseLabel
} from './cloud-bots-display'
import { useCloudBotRuns, useCloudBots } from './use-cloud-bots'

/** The cloud bots this person may use, and the runs waiting on them. Setup is in the Orca app. */
export function CloudBotsScreen() {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const router = useRouter()
  const enrollment = useCloudEnrollment()
  const bots = useCloudBots(enrollment)
  const waiting = useCloudBotRuns(enrollment, { needsMe: true })
  const list = bots.data ?? []
  return (
    <SettingsScreen title={t('cloudBots.list.title', 'Cloud bots')} onBack={() => router.back()}>
      {(waiting.data ?? []).length > 0 ? (
        <SettingsSection first title={t('cloudBots.list.needsYou', 'Needs you')}>
          {(waiting.data ?? []).map((run) => (
            <ListRow
              key={run.runId}
              title={run.title ?? run.repoFullName}
              subtitle={`${run.botName ?? ''}${run.botName ? ' · ' : ''}${runPhaseLabel(run.phase, t)}`}
              subtitleColor={colors.statusAmber}
              navigates
              onPress={() => router.push(`/cloud-bots/runs/${run.runId}`)}
            />
          ))}
        </SettingsSection>
      ) : null}
      <SettingsSection
        first={(waiting.data ?? []).length === 0}
        title={t('cloudBots.list.bots', 'Bots')}
        footer={t('cloudBots.list.footer', 'Set up and change bots in the Orca app.')}
      >
        {list.length === 0 ? (
          <SettingsEmptyRow key="empty">
            {bots.isPending
              ? t('common.loading', 'Loading…')
              : bots.isError
                ? failureMessage(failureState(cloudBotsFailureOf(bots.error)), t)
                : t('cloudBots.list.empty', 'No cloud bots you can use.')}
          </SettingsEmptyRow>
        ) : (
          list.map((bot) => (
            <ListRow
              key={bot.botId}
              title={bot.name}
              subtitle={`${botStateLabel(bot.state, t)} · ${capabilityLine(bot.me.capabilities, t)}`}
              navigates
              onPress={() => router.push(`/cloud-bots/${bot.botId}`)}
            />
          ))
        )}
      </SettingsSection>
    </SettingsScreen>
  )
}
