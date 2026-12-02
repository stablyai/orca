import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'expo-router'
import { useState } from 'react'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  SettingsEmptyRow,
  SettingsScreen,
  SettingsSection
} from '../settings/settings-screen-frame'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../worktree/agent-lineage/agent-row-display'
import { useCloudEnrollment } from '../cloud/use-cloud-workspaces'
import { CloudBotComposer } from './CloudBotComposer'
import { cloudBotsFailureOf } from './cloud-bots-gateway'
import {
  botStateLabel,
  capabilityLine,
  failureMessage,
  failureState,
  runPhaseLabel
} from './cloud-bots-display'
import { harnessLine } from '../../../src/shared/cloud-bots-gateway/cloud-bots-harness'
import { cloudBotsKeys, useCloudBot, useCloudBotRuns, useCloudBotsRequest } from './use-cloud-bots'

/** One bot: what the person may do with it, its runs, and (with `ask`) a box to start a run. */
export function CloudBotRunsScreen(props: { botId: string }) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const router = useRouter()
  const queryClient = useQueryClient()
  const enrollment = useCloudEnrollment()
  const request = useCloudBotsRequest()
  const bot = useCloudBot(enrollment, props.botId)
  const runs = useCloudBotRuns(enrollment, { botId: props.botId })
  const detail = bot.data ?? null
  // Run ages count from the last answer; before one, from when the screen opened.
  const [openedAt] = useState(() => Date.now())
  const now = runs.dataUpdatedAt || openedAt
  if (!detail) {
    return (
      <SettingsScreen title={t('cloudBots.list.title', 'Cloud bots')} onBack={() => router.back()}>
        <SettingsSection first>
          <SettingsEmptyRow>
            {bot.isError
              ? failureMessage(failureState(cloudBotsFailureOf(bot.error)), t)
              : t('common.loading', 'Loading…')}
          </SettingsEmptyRow>
        </SettingsSection>
      </SettingsScreen>
    )
  }
  const canAsk = detail.me.capabilities.includes('ask') && detail.bot.state === 'enabled'
  return (
    <SettingsScreen title={detail.bot.name} onBack={() => router.back()}>
      <SettingsSection first>
        <ListRow
          key="state"
          title={botStateLabel(detail.bot.state, t)}
          subtitle={capabilityLine(detail.me.capabilities, t)}
        />
        <ListRow
          key="agent"
          title={t('cloudBots.bot.agent', 'Agent')}
          value={harnessLine(detail.policy.harness)}
        />
      </SettingsSection>
      {canAsk ? (
        <SettingsSection title={t('cloudBots.ask.title', 'Ask {{bot}}', { bot: detail.bot.name })}>
          <CloudBotComposer
            testID="cloud-bot-ask"
            placeholder={t('cloudBots.ask.placeholder', 'What should it do?')}
            sendLabel={t('cloudBots.ask.send', 'Start')}
            onSend={async (text, requestId) => {
              const started = await request((call) =>
                call('startConversation', { botId: detail.bot.botId, text }, { requestId })
              )
              void queryClient.invalidateQueries({
                queryKey: cloudBotsKeys.all(enrollment?.deviceSessionId ?? null)
              })
              if (started) {
                router.push(`/cloud-bots/runs/${started.runId}`)
              }
            }}
          />
        </SettingsSection>
      ) : null}
      <SettingsSection title={t('cloudBots.runs.title', 'Runs')}>
        {(runs.data ?? []).length === 0 ? (
          <SettingsEmptyRow key="empty">
            {runs.isPending
              ? t('common.loading', 'Loading…')
              : runs.isError
                ? failureMessage(failureState(cloudBotsFailureOf(runs.error)), t)
                : t('cloudBots.runs.empty', 'No runs yet.')}
          </SettingsEmptyRow>
        ) : (
          (runs.data ?? []).map((run) => (
            <ListRow
              key={run.runId}
              title={run.title ?? run.repoFullName}
              subtitle={`${runPhaseLabel(run.phase, t)} · ${formatTimeAgo(run.updatedAt, now)}`}
              navigates
              onPress={() => router.push(`/cloud-bots/runs/${run.runId}`)}
            />
          ))
        )}
      </SettingsSection>
    </SettingsScreen>
  )
}
