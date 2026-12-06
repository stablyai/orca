import { useState } from 'react'
import { TriangleAlert } from 'lucide-react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { Banner } from '../ui/components/Banner'
import { Spinner } from '../ui/components/Progress'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { MotionSurface, Pressable, ScrollView, View } from '../ui/primitives'
import { pressScaleStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
import type { AgentHistoryRestartOffer } from './use-agent-history-restart-offer'
import type { AgentHistoryHandoffLaunchNotice } from './use-agent-history-handoff'
import { useLaunchedAgentOpener } from '../session/agent-launch/launched-agent-opener'
import { useClipboardWriter } from '../platform/clipboard/clipboard'
import { AutoHeight, Presence } from '../components/motion/AutoHeight'
import { HostRouteNoticeBanner } from '../components/host-connection/HostRouteNoticeBanner'
import type { AiVaultScanIssue } from '../../../src/shared/ai-vault/contracts/ai-vault-types'
import {
  aiVaultScanIssueKey,
  aiVaultScanNoticeIssues,
  blockingAiVaultScanIssue,
  skippedAiVaultTranscriptIssues
} from '../../../src/shared/ai-vault/scanning/ai-vault-scan-issue-state'

// Many skipped transcripts scroll inside the notice instead of pushing the list off screen.
const ISSUE_LIST_MAX_HEIGHT = 160

/** Splits scan issues like desktop History: host/scope/notice rows keep their own text; only kind-less ones count as skipped. */
export function AgentHistoryScanNotices({
  sessions,
  issues
}: {
  sessions: readonly unknown[]
  issues: readonly AiVaultScanIssue[]
}) {
  const scan = { sessions, issues }
  const blocking = blockingAiVaultScanIssue(scan)
  const notices = aiVaultScanNoticeIssues(scan)
  const skipped = skippedAiVaultTranscriptIssues(scan)
  // One notice at a time, the one that matters most, so the sessions stay in view.
  return (
    <>
      {blocking ? (
        // Why the list is empty: a persistent error, so a danger Banner with no ✕.
        <Banner tone="danger" title={blocking.message} className="mx-4 mt-2" />
      ) : notices.length > 0 ? (
        <View className="mx-4 mt-2 rounded-lg bg-card px-3 py-2">
          <AutoHeight maxHeight={ISSUE_LIST_MAX_HEIGHT}>
            <ScrollView contentContainerClassName="gap-2" nestedScrollEnabled>
              {notices.map((issue) => (
                <Text
                  key={aiVaultScanIssueKey(issue)}
                  variant="footnote"
                  tone={issue.kind === 'host' ? 'danger' : 'muted'}
                >
                  {issue.message}
                </Text>
              ))}
            </ScrollView>
          </AutoHeight>
        </View>
      ) : skipped.length > 0 ? (
        <AgentHistorySkippedNotice issues={skipped} />
      ) : null}
    </>
  )
}

/** Says how many transcripts the scan skipped, with the paths and reasons one tap away. */
function AgentHistorySkippedNotice({ issues }: { issues: readonly AiVaultScanIssue[] }) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const [shown, setShown] = useState(false)
  const count = issues.length
  return (
    <View className="mx-4 mt-2 rounded-lg bg-card px-3 py-2">
      <View className="flex-row items-center gap-2">
        <Icon icon={TriangleAlert} size={16} color={colors.warningText} />
        <Text variant="footnote" tone="muted" className="flex-1">
          {count === 1
            ? t('agentHistory.panel.skipped_one', '{{count}} transcript skipped', { count })
            : t('agentHistory.panel.skipped_other', '{{count}} transcripts skipped', { count })}
        </Text>
        <Pressable
          onPress={() => setShown((value) => !value)}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityState={{ expanded: shown }}
        >
          {({ pressed }) => (
            <MotionSurface style={pressScaleStyle(pressed, reduceMotion)}>
              <Text variant="footnote" weight="semibold">
                {shown
                  ? t('agentHistory.panel.hideDetails', 'Hide details')
                  : t('agentHistory.panel.showDetails', 'Show details')}
              </Text>
            </MotionSurface>
          )}
        </Pressable>
      </View>
      <AutoHeight maxHeight={ISSUE_LIST_MAX_HEIGHT}>
        {shown ? (
          <ScrollView contentContainerClassName="mt-2 gap-2" nestedScrollEnabled>
            {issues.map((issue) => (
              <View key={aiVaultScanIssueKey(issue)} className="gap-0.5">
                <Text variant="caption" numberOfLines={2}>
                  {issue.path}
                </Text>
                <Text variant="caption" tone="muted">
                  {issue.message}
                </Text>
              </View>
            ))}
          </ScrollView>
        ) : null}
      </AutoHeight>
    </View>
  )
}

export function AgentHistoryResumeNotice({
  message,
  onDismiss
}: {
  message: string | null
  onDismiss: () => void
}) {
  return (
    <Presence>
      {message ? <HostRouteNoticeBanner message={message} onDismiss={onDismiss} /> : null}
    </Presence>
  )
}

/** A handed-off agent the user should look at: its host's note, or the context it did not get to copy in. */
export function AgentHistoryHandoffNotice({
  notice,
  onDismiss
}: {
  notice: AgentHistoryHandoffLaunchNotice | null
  onDismiss: () => void
}) {
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const openAgent = useLaunchedAgentOpener(notice?.opens ?? null)
  const [copied, setCopied] = useState<{ prompt: string; ok: boolean } | null>(null)
  const prompt = notice?.prompt
  const state = prompt && copied?.prompt === prompt ? copied : null
  const message = !prompt
    ? (notice?.warning ?? '')
    : !state
      ? t(
          'session.prAiTriageLaunch.promptNotSent',
          "The agent started, but the prompt wasn't sent."
        )
      : state.ok
        ? t('agentHistory.handoff.promptCopied', 'Prompt copied. Open the agent to paste it.')
        : t('components.agentLaunchNotice.copyFailed', "Couldn't copy")
  const open = openAgent
    ? { label: t('automations.mobile.openAgent', 'Open agent'), onPress: openAgent }
    : undefined
  return (
    <Presence>
      {notice ? (
        <HostRouteNoticeBanner
          message={message}
          action={
            prompt && !state?.ok
              ? {
                  label: t('components.agentLaunchNotice.copyPrompt', 'Copy prompt'),
                  onPress: () => {
                    clipboard.writeText(prompt).then(
                      () => setCopied({ prompt, ok: true }),
                      () => setCopied({ prompt, ok: false })
                    )
                  }
                }
              : open
          }
          onDismiss={onDismiss}
        />
      ) : null}
    </Presence>
  )
}

/** Whether the restart offer has something to say. */
export function agentHistoryInterruptedShown(offer: AgentHistoryRestartOffer): boolean {
  return offer.count > 0 || offer.failedCount > 0 || offer.requestFailed
}

/** Desktop's resume-after-restart offer, as the phone's notice strip: "3 chats were interrupted · Resume all". */
export function AgentHistoryInterruptedNotice({ offer }: { offer: AgentHistoryRestartOffer }) {
  const t = useMobileTranslation()
  const { count, failedCount, requestFailed, resuming } = offer
  const shown = agentHistoryInterruptedShown(offer)
  const message = requestFailed
    ? t('agentHistory.interrupted.failed', "Couldn't resume the interrupted chats.")
    : count > 0
      ? count === 1
        ? t('agentHistory.interrupted.count_one', '{{count}} chat was interrupted', { count })
        : t('agentHistory.interrupted.count_other', '{{count}} chats were interrupted', { count })
      : failedCount === 1
        ? t('agentHistory.interrupted.failedCount_one', "{{count}} chat couldn't resume", {
            count: failedCount
          })
        : t('agentHistory.interrupted.failedCount_other', "{{count}} chats couldn't resume", {
            count: failedCount
          })
  const action =
    !resuming && (count > 0 || requestFailed)
      ? {
          label: requestFailed
            ? t('common.retry', 'Retry')
            : t('agentHistory.interrupted.resumeAll', 'Resume all'),
          onPress: offer.resumeAll
        }
      : undefined
  return (
    <Presence>
      {shown ? (
        <HostRouteNoticeBanner
          message={message}
          leading={resuming ? <Spinner /> : undefined}
          action={action}
          onDismiss={offer.dismiss}
        />
      ) : null}
    </Presence>
  )
}
