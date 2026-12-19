import { useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native'
import { TriangleAlert, X } from 'lucide-react-native'
import { radii, spacing, typography, pressedStyle } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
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
  aiVaultScanNoticeKey,
  blockingAiVaultScanIssue,
  skippedAiVaultTranscriptIssues
} from '../../../src/shared/ai-vault/scanning/ai-vault-scan-issue-state'

// Many skipped transcripts scroll inside the notice instead of pushing the list off screen.
const ISSUE_LIST_MAX_HEIGHT = 160
const dismissedScanNoticeKeys = new Set<string>()

/** Splits scan issues like desktop History: host/scope/notice rows keep their own text; only kind-less ones count as skipped. */
export function AgentHistoryScanNotices({
  hostId,
  sessions,
  issues
}: {
  hostId: string
  sessions: readonly unknown[]
  issues: readonly AiVaultScanIssue[]
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [, setDismissVersion] = useState(0)
  const scopeKey = (key: string): string => `${hostId}:${key}`
  const dismiss = (key: string): void => {
    dismissedScanNoticeKeys.add(scopeKey(key))
    setDismissVersion((v) => v + 1)
  }

  const scan = { sessions, issues }
  const blocking = blockingAiVaultScanIssue(scan)
  const blockingKey = blocking ? aiVaultScanNoticeKey(blocking) : null
  const visibleBlocking =
    blocking && blockingKey && !dismissedScanNoticeKeys.has(scopeKey(blockingKey)) ? blocking : null
  const notices = aiVaultScanNoticeIssues(scan).filter(
    (issue) => !dismissedScanNoticeKeys.has(scopeKey(aiVaultScanNoticeKey(issue)))
  )
  const skipped = skippedAiVaultTranscriptIssues(scan)
  const skippedKey =
    skipped.length > 0
      ? `skipped:${skipped.length}:${skipped.map((issue) => aiVaultScanIssueKey(issue)).join('|')}`
      : null
  const showSkipped = Boolean(skippedKey && !dismissedScanNoticeKeys.has(scopeKey(skippedKey)))
  const closeLabel = t('common.close', 'Close')
  // One notice at a time, the one that matters most, so the sessions stay in view.
  return (
    <>
      {visibleBlocking && blockingKey ? (
        <View style={styles.notice}>
          <View style={styles.noticeRow}>
            <Text style={[styles.hostIssueText, styles.flexText]}>{visibleBlocking.message}</Text>
            <Pressable
              style={({ pressed }) => pressed && pressedStyle}
              onPress={() => dismiss(blockingKey)}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={closeLabel}
            >
              <X size={16} color={colors.statusRed} strokeWidth={2} />
            </Pressable>
          </View>
        </View>
      ) : notices.length > 0 ? (
        <View style={styles.notice}>
          <AutoHeight maxHeight={ISSUE_LIST_MAX_HEIGHT}>
            <ScrollView contentContainerStyle={styles.noticeList} nestedScrollEnabled>
              {notices.map((issue) => {
                const key = aiVaultScanNoticeKey(issue)
                return (
                  <View key={key} style={styles.noticeRow}>
                    <Text
                      style={
                        issue.kind === 'host'
                          ? [styles.hostIssueText, styles.flexText]
                          : styles.noticeText
                      }
                    >
                      {issue.message}
                    </Text>
                    <Pressable
                      style={({ pressed }) => pressed && pressedStyle}
                      onPress={() => dismiss(key)}
                      hitSlop={10}
                      accessibilityRole="button"
                      accessibilityLabel={closeLabel}
                    >
                      <X
                        size={16}
                        color={issue.kind === 'host' ? colors.statusRed : colors.textSecondary}
                        strokeWidth={2}
                      />
                    </Pressable>
                  </View>
                )
              })}
            </ScrollView>
          </AutoHeight>
        </View>
      ) : showSkipped && skippedKey ? (
        <AgentHistorySkippedNotice issues={skipped} onDismiss={() => dismiss(skippedKey)} />
      ) : null}
    </>
  )
}

/** Says how many transcripts the scan skipped, with the paths and reasons one tap away. */
function AgentHistorySkippedNotice({
  issues,
  onDismiss
}: {
  issues: readonly AiVaultScanIssue[]
  onDismiss: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const [shown, setShown] = useState(false)
  const count = issues.length
  return (
    <View style={styles.notice}>
      <View style={styles.noticeRow}>
        <TriangleAlert size={14} color={colors.statusAmber} strokeWidth={2.2} />
        <Text style={styles.noticeText}>
          {count === 1
            ? t('agentHistory.panel.skipped_one', '{{count}} transcript skipped', { count })
            : t('agentHistory.panel.skipped_other', '{{count}} transcripts skipped', { count })}
        </Text>
        <Pressable
          style={({ pressed }) => pressed && pressedStyle}
          onPress={() => setShown((value) => !value)}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityState={{ expanded: shown }}
        >
          <Text style={styles.noticeAction}>
            {shown
              ? t('agentHistory.panel.hideDetails', 'Hide details')
              : t('agentHistory.panel.showDetails', 'Show details')}
          </Text>
        </Pressable>
        <Pressable
          style={({ pressed }) => pressed && pressedStyle}
          onPress={onDismiss}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('common.close', 'Close')}
        >
          <X size={16} color={colors.textSecondary} strokeWidth={2} />
        </Pressable>
      </View>
      <AutoHeight maxHeight={ISSUE_LIST_MAX_HEIGHT}>
        {shown ? (
          <ScrollView contentContainerStyle={styles.issueList} nestedScrollEnabled>
            {issues.map((issue) => (
              <View key={aiVaultScanIssueKey(issue)} style={styles.issue}>
                <Text style={styles.issuePath} numberOfLines={2}>
                  {issue.path}
                </Text>
                <Text style={styles.issueMessage}>{issue.message}</Text>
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
  const colors = useMobileColors()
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
          leading={
            resuming ? <ActivityIndicator size="small" color={colors.textSecondary} /> : undefined
          }
          action={action}
          onDismiss={offer.dismiss}
        />
      ) : null}
    </Presence>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  notice: {
    marginHorizontal: spacing.lg,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.surface,
    backgroundColor: colors.bgPanel
  },
  noticeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  noticeText: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: 13
  },
  hostIssueText: {
    color: colors.statusRed,
    fontSize: 13
  },
  flexText: {
    flex: 1
  },
  noticeList: {
    gap: spacing.sm
  },
  noticeAction: {
    color: colors.textPrimary,
    fontSize: 13,
    fontWeight: '600'
  },
  issueList: {
    marginTop: spacing.sm,
    gap: spacing.sm
  },
  issue: { gap: 2 },
  issuePath: {
    color: colors.textPrimary,
    fontSize: typography.metaSize
  },
  issueMessage: {
    color: colors.textSecondary,
    fontSize: typography.metaSize
  }
}))
