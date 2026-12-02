import { useRouter } from 'expo-router'
import { useEffect } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  SettingsEmptyRow,
  SettingsScreen,
  SettingsSection
} from '../settings/settings-screen-frame'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useCloudEnrollment } from '../cloud/use-cloud-workspaces'
import { cloudBotsFailureOf } from './cloud-bots-gateway'
import { runLinkLine, type RunLinkState } from './cloud-bots-run-link'
import { useCloudBotRunLink } from './use-cloud-bots'

/**
 * Opens a cloud-bot run link (from Slack) on the phone: resolves it as this person and replaces itself
 * with the run. A link that is malformed, unknown, revoked, another team's, or for a run this person
 * may not inspect reads the same, and nothing about the run is shown until the server allows it.
 */
export function CloudBotRunLinkScreen(props: { token: string | null }) {
  useMobileColorScheme()
  const t = useMobileTranslation()
  const router = useRouter()
  const enrollment = useCloudEnrollment()
  const link = useCloudBotRunLink(enrollment, props.token)
  const runId = link.data?.runId ?? null
  useEffect(() => {
    if (runId) {
      router.replace(`/cloud-bots/runs/${runId}`)
    }
  }, [router, runId])

  const state: RunLinkState =
    props.token === null
      ? { kind: 'unknown' }
      : enrollment === null || (link.isSuccess && link.data === null)
        ? { kind: 'not_connected' }
        : link.isError
          ? { kind: 'failed', failure: cloudBotsFailureOf(link.error) }
          : { kind: 'loading' }
  return (
    <SettingsScreen title={t('cloudBots.run.title', 'Run')} onBack={() => router.back()}>
      <SettingsSection first>
        <SettingsEmptyRow>{runLinkLine(state, t)}</SettingsEmptyRow>
      </SettingsSection>
    </SettingsScreen>
  )
}
