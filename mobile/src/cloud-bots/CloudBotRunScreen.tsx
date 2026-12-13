import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from 'expo-router'
import { useRef, useState } from 'react'
import { ConfirmModal } from '../components/sheets/ConfirmModal'
import { ListRow } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { openExternalLink } from '../platform/external-links/external-link'
import {
  SettingsEmptyRow,
  SettingsNote,
  SettingsScreen,
  SettingsSection
} from '../settings/settings-screen-frame'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useCloudEnrollment } from '../cloud/use-cloud-workspaces'
import { CloudBotBoardSummary } from './CloudBotBoardSummary'
import { CloudBotComposer } from './CloudBotComposer'
import { CloudBotRunReview } from './CloudBotRunReview'
import { reviewableTasks } from './cloud-bots-review'
import { takenOverFooter, takenOverTaskKeys } from './cloud-bots-takeover'
import { retryableRequestIds } from './cloud-bots-request-id'
import { cloudBotsFailureOf } from './cloud-bots-gateway'
import {
  canFollowUp,
  canStop,
  failureMessage,
  failureState,
  isTerminalPhase,
  reviewLink,
  runPhaseLabel,
  safeReviewUrl,
  taskStateLabel,
  waitReasonLabel
} from './cloud-bots-display'
import {
  cloudBotsKeys,
  isRefusal,
  useCloudBotBoard,
  useCloudBotRun,
  useCloudBotsNeedsYou,
  useCloudBotsRequest
} from './use-cloud-bots'

/**
 * One cloud bot run on the phone: its state, a read-only progress summary, each task's changes
 * (published or not) with the publish approval's decisions, the pull request, and what the person
 * may do here (follow up, answer a question, stop). Takeover and the rest are in the Orca app.
 */
export function CloudBotRunScreen(props: { runId: string }) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const router = useRouter()
  const queryClient = useQueryClient()
  const enrollment = useCloudEnrollment()
  const request = useCloudBotsRequest()
  const runQuery = useCloudBotRun(enrollment, props.runId)
  const run = runQuery.data ?? null
  const board = useCloudBotBoard(
    enrollment,
    props.runId,
    run !== null && !isTerminalPhase(run.phase)
  )
  const needsYou = useCloudBotsNeedsYou(enrollment)
  const [confirmStop, setConfirmStop] = useState(false)
  // One stop per screen: a retried tap replays the first stop instead of sending another.
  const stopIds = useRef(retryableRequestIds())
  const [actionError, setActionError] = useState<string | null>(null)
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: cloudBotsKeys.all(enrollment?.deviceSessionId ?? null)
    })

  const title = run?.title ?? run?.repoFullName ?? t('cloudBots.run.title', 'Run')
  // A refusal after an earlier answer (a lost grant, a run that became private) hides the stale copy.
  if (!run || isRefusal(runQuery.error)) {
    return (
      <SettingsScreen title={title} onBack={() => router.back()}>
        <SettingsSection first>
          <SettingsEmptyRow>
            {runQuery.isError
              ? failureMessage(failureState(cloudBotsFailureOf(runQuery.error)), t)
              : t('common.loading', 'Loading…')}
          </SettingsEmptyRow>
        </SettingsSection>
      </SettingsScreen>
    )
  }

  const stop = async () => {
    setConfirmStop(false)
    setActionError(null)
    try {
      await request((call) =>
        call('stopRun', { runId: run.runId }, { requestId: stopIds.current.idFor(run.runId) })
      )
      stopIds.current.settled()
      void refresh()
    } catch (failure) {
      setActionError(failureMessage(failureState(cloudBotsFailureOf(failure)), t))
    }
  }
  const questions = (needsYou.data ?? []).filter(
    (item) =>
      item.runId === run.runId &&
      item.kind === 'question' &&
      item.approval &&
      item.actions.includes('answer')
  )
  const wait = waitReasonLabel(run.waitReason, t)
  const takenOver = takenOverTaskKeys(run)
  const takenOverNote = takenOverFooter(takenOver, t)
  const review = safeReviewUrl(reviewLink(run))
  const reviewable = reviewableTasks(run)
  return (
    <SettingsScreen
      title={title}
      onBack={() => router.back()}
      overlays={
        <ConfirmModal
          visible={confirmStop}
          title={t('cloudBots.stop.title', 'Stop this run?')}
          message={t(
            'cloudBots.stop.message',
            'The bot stops working. Work it already pushed stays on its branch.'
          )}
          confirmLabel={t('cloudBots.stop.confirm', 'Stop')}
          destructive
          onConfirm={() => void stop()}
          onCancel={() => setConfirmStop(false)}
        />
      }
    >
      <SettingsSection first title={run.botName ?? t('cloudBots.run.bot', 'Cloud bot')}>
        <ListRow
          key="phase"
          title={runPhaseLabel(run.phase, t)}
          {...(wait ? { subtitle: wait } : {})}
          {...(run.phase === 'needs_you' ? { subtitleColor: colors.statusAmber } : {})}
        />
        <ListRow key="repo" title={run.repoFullName} value={run.baseRef} />
        {run.outcomeSummary ? <ListRow key="outcome" title={run.outcomeSummary} wrapTitle /> : null}
      </SettingsSection>
      {board.data && !isRefusal(board.error) ? <CloudBotBoardSummary board={board.data} /> : null}
      {isRefusal(board.error) ? (
        <SettingsSection title={t('cloudBots.board.title', 'Progress')}>
          <SettingsEmptyRow>
            {failureMessage(failureState(cloudBotsFailureOf(board.error)), t)}
          </SettingsEmptyRow>
        </SettingsSection>
      ) : null}
      {run.tasks.length > 0 ? (
        <SettingsSection
          title={t('cloudBots.run.tasks', 'Tasks')}
          {...(takenOverNote ? { footer: takenOverNote } : {})}
        >
          {run.tasks.map((task) => (
            <ListRow
              key={task.taskKey}
              title={task.title}
              value={
                takenOver.has(task.taskKey)
                  ? t('cloudBots.task.takenOver', 'Taken over')
                  : taskStateLabel(task.state, t)
              }
            />
          ))}
        </SettingsSection>
      ) : null}
      {questions.map((item) => (
        <SettingsSection
          key={item.approval!.approvalId}
          title={t('cloudBots.question.title', 'The bot asks')}
          footer={item.approval!.prompt}
        >
          <CloudBotComposer
            testID="cloud-bot-answer"
            placeholder={t('cloudBots.question.placeholder', 'Your answer')}
            sendLabel={t('cloudBots.question.send', 'Answer')}
            onSend={async (answer, requestId) => {
              await request((call) =>
                call(
                  'answerQuestion',
                  { approvalId: item.approval!.approvalId, answer },
                  { requestId }
                )
              )
              void refresh()
            }}
          />
        </SettingsSection>
      ))}
      <CloudBotRunReview
        enrollment={enrollment}
        runId={run.runId}
        tasks={reviewable}
        needsYou={needsYou.data}
        onDecided={() => void refresh()}
      />
      {review || reviewable.length === 0 ? (
        <SettingsSection title={t('cloudBots.review.title', 'Review')}>
          {review ? (
            <ListRow
              key="pr"
              title={t('cloudBots.review.openPr', 'Open pull request')}
              accessibilityRole="link"
              navigates
              onPress={() => openExternalLink(review)}
            />
          ) : (
            <SettingsEmptyRow key="none">
              {t('cloudBots.review.inApp', 'Review it in the Orca app.')}
            </SettingsEmptyRow>
          )}
        </SettingsSection>
      ) : null}
      {canFollowUp(run) ? (
        <SettingsSection title={t('cloudBots.followUp.title', 'Follow up')}>
          <CloudBotComposer
            testID="cloud-bot-follow-up"
            placeholder={t('cloudBots.followUp.placeholder', 'Tell the bot what else to do')}
            sendLabel={t('cloudBots.followUp.send', 'Send')}
            onSend={async (text, requestId) => {
              await request((call) =>
                call('postMessage', { conversationId: run.conversationId, text }, { requestId })
              )
              void refresh()
            }}
          />
        </SettingsSection>
      ) : null}
      {canStop(run) ? (
        <SettingsSection>
          <ListRow
            key="stop"
            title={t('cloudBots.stop.row', 'Stop run')}
            destructive
            accessibilityRole="button"
            onPress={() => setConfirmStop(true)}
          />
        </SettingsSection>
      ) : null}
      {actionError ? <SettingsNote error>{actionError}</SettingsNote> : null}
    </SettingsScreen>
  )
}
