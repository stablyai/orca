import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Square } from 'lucide-react-native'
import { useState } from 'react'
import { Alert, Animated as ScrollAnimated, Pressable, Text, TextInput, View } from 'react-native'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { triggerError, triggerSuccess } from '../../platform/haptics/haptics'
import { pressedStyle } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { homeWorkflowRunsQueryKey } from '../../workflows/use-home-workflow-runs'
import {
  workflowRunAnswer,
  workflowRunRead,
  workflowRunStop,
  type PhoneWorkflowDecision,
  type PhoneWorkflowRun,
  type PhoneWorkflowStep
} from '../../workflows/workflow-run-operations'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from '../tabs/MobileHomeTabHeader'
import {
  workflowStatusColor,
  workflowStatusLabel,
  workspaceName
} from '../../workflows/workflow-run-presentation'
import { homeSectionStylesSheet } from './home-section-styles'

const RUN_POLL_MS = 3_000
const OUTPUT_EXCERPT_CHARS = 600

/** One run, as the desktop's run view: its «Your turn» asks, its steps, and Stop. */
export function HomeWorkflowRunDetail(props: {
  client: RpcClient
  hostId: string
  runId: string
  active: boolean
  bottomInset: number
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(homeSectionStylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const tabTitle = useMobileHomeTabTitle()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['home-workflow-run', props.hostId, props.runId],
    queryFn: async () =>
      workflowRunRead.interpret(
        await workflowRunRead.request(props.client, { runId: props.runId })
      ),
    refetchInterval: props.active ? RUN_POLL_MS : false,
    retry: false
  })
  const run = query.data ?? null
  const settle = (next: PhoneWorkflowRun | null) => {
    if (next) {
      queryClient.setQueryData(['home-workflow-run', props.hostId, props.runId], next)
    }
    void queryClient.invalidateQueries({ queryKey: homeWorkflowRunsQueryKey(props.hostId) })
  }
  const live = run?.status === 'running' || run?.status === 'waiting'
  const stop = () =>
    Alert.alert(
      t('home.workflows.stopTitle', 'Stop this run?'),
      t(
        'home.workflows.stopMessage',
        'Steps in progress end; you can start it again on your computer.'
      ),
      [
        { text: t('common.cancel', 'Cancel'), style: 'cancel' },
        {
          text: t('home.workflows.stop', 'Stop'),
          style: 'destructive',
          onPress: () =>
            void workflowRunStop
              .request(props.client, { runId: props.runId })
              .then((reply) => {
                workflowRunStop.interpret(reply)
                settle(null)
                void query.refetch()
              })
              .catch(() => {
                triggerError()
                Alert.alert(t('home.workflows.stopFailed', 'Couldn’t stop the run'))
              })
        }
      ]
    )
  const title = run?.flowName || t('home.workflows.untitled', 'Workflow')
  return (
    <>
      <MobileHomeTabHeader
        title={title}
        tabTitle={tabTitle}
        trailing={
          live ? (
            <NavBarButton
              icon={Square}
              accessibilityLabel={t('home.workflows.stop', 'Stop')}
              onPress={stop}
            />
          ) : undefined
        }
      />
      <ScrollAnimated.ScrollView
        {...tabTitle.scrollProps}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          { paddingBottom: props.bottomInset },
          isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
        ]}
      >
        <View style={styles.content}>
          {run ? (
            <RunBody run={run} client={props.client} onSettled={settle} />
          ) : query.error ? (
            <MobileStateView
              title={t('home.workflows.loadFailed', 'Couldn’t load this run')}
              message={query.error.message}
              action={{ label: t('common.retry', 'Retry'), onPress: () => void query.refetch() }}
            />
          ) : (
            <MobileStateView loading title={t('home.workflows.loadingRun', 'Loading run…')} />
          )}
        </View>
      </ScrollAnimated.ScrollView>
    </>
  )
}

function RunBody(props: {
  run: PhoneWorkflowRun
  client: RpcClient
  onSettled: (run: PhoneWorkflowRun | null) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(homeSectionStylesSheet)
  const colors = useMobileColors()
  const { run } = props
  return (
    <>
      <View style={styles.card}>
        <View style={styles.statusRow}>
          <View
            style={[
              styles.dot,
              { backgroundColor: workflowStatusColor(run.status, run.pending.length, colors) }
            ]}
          />
          <Text style={styles.cardTitle}>
            {workflowStatusLabel(run.status, run.pending.length, t)}
          </Text>
        </View>
        <Text style={styles.cardMeta}>{workspaceName(run.worktreeId)}</Text>
        {run.error ? <Text style={styles.destructiveLabel}>{run.error}</Text> : null}
      </View>
      {run.pending.map((decision) => (
        <DecisionCard
          key={decision.id}
          runId={run.id}
          decision={decision}
          client={props.client}
          onSettled={props.onSettled}
        />
      ))}
      {run.steps.length > 0 ? (
        <>
          <MobileHomeSectionHeading
            title={t('home.workflows.steps', 'Steps')}
            count={run.steps.length}
            first={false}
          />
          <ListGroup>
            {run.steps.map((step) => (
              <StepRow key={step.id} step={step} />
            ))}
          </ListGroup>
        </>
      ) : null}
    </>
  )
}

function StepRow({ step }: { step: PhoneWorkflowStep }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(homeSectionStylesSheet)
  const colors = useMobileColors()
  const [open, setOpen] = useState(false)
  const color =
    step.status === 'done'
      ? colors.agentDone
      : step.status === 'failed'
        ? colors.statusRed
        : step.status === 'waiting'
          ? colors.agentQuestion
          : step.status === 'running'
            ? colors.agentWorking
            : colors.textMuted
  const excerpt = (step.error ?? step.output).trim()
  return (
    <ListRow
      title={step.title || t('home.workflows.step', 'Step')}
      subtitle={[step.agent, step.outcome].filter(Boolean).join(' · ') || undefined}
      leading={<View style={[styles.dot, { backgroundColor: color }]} />}
      expanded={excerpt ? open : undefined}
      onPress={excerpt ? () => setOpen((value) => !value) : undefined}
      detail={
        open && excerpt ? (
          <Text style={styles.excerpt}>
            {excerpt.length > OUTPUT_EXCERPT_CHARS
              ? `${excerpt.slice(0, OUTPUT_EXCERPT_CHARS)}…`
              : excerpt}
          </Text>
        ) : undefined
      }
    />
  )
}

/** A «Your turn» ask: its prompt and context, and its choices or a free answer with Continue. */
function DecisionCard(props: {
  runId: string
  decision: PhoneWorkflowDecision
  client: RpcClient
  onSettled: (run: PhoneWorkflowRun | null) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(homeSectionStylesSheet)
  const colors = useMobileColors()
  const [text, setText] = useState('')
  const [sending, setSending] = useState<string | null>(null)
  const { decision } = props
  const answer = (choice: string | null) => {
    setSending(choice ?? '')
    void workflowRunAnswer
      .request(props.client, {
        runId: props.runId,
        decisionId: decision.id,
        ...(choice === null ? {} : { choice }),
        ...(text.trim() === '' ? {} : { text: text.trim() })
      })
      .then((reply) => {
        triggerSuccess()
        props.onSettled(workflowRunAnswer.interpret(reply))
      })
      .catch(() => {
        triggerError()
        Alert.alert(t('home.workflows.answerFailed', 'Couldn’t send your answer'))
      })
      .finally(() => setSending(null))
  }
  // A restart re-asks the start fields, which only the desktop form fills.
  const onDesktopOnly = decision.fields.length > 0
  return (
    <View style={[styles.card, styles.askCard]}>
      <Text style={styles.tag}>{t('home.workflows.yourTurn', 'Your turn')}</Text>
      <Text style={styles.cardTitle}>{decision.title}</Text>
      {decision.prompt ? <Text style={styles.cardBody}>{decision.prompt}</Text> : null}
      {decision.context.map((entry) => (
        <Text key={entry.key} style={styles.cardMeta}>
          {entry.key}: {entry.value}
        </Text>
      ))}
      {onDesktopOnly ? (
        <Text style={styles.cardMeta}>
          {t('home.workflows.answerOnDesktop', 'This answer needs the form on your computer.')}
        </Text>
      ) : (
        <>
          <TextInput
            style={styles.input}
            value={text}
            onChangeText={setText}
            placeholder={t('home.workflows.answerPlaceholder', 'Add a note (optional)')}
            placeholderTextColor={colors.textMuted}
            multiline
          />
          <View style={styles.actions}>
            {(decision.choices.length > 0 ? decision.choices : [null]).map((choice, index) => (
              <Pressable
                key={choice ?? 'continue'}
                accessibilityRole="button"
                disabled={sending !== null}
                onPress={() => answer(choice)}
                style={({ pressed }) => [
                  index === 0 ? styles.primaryButton : styles.secondaryButton,
                  (pressed || sending === (choice ?? '')) && pressedStyle
                ]}
              >
                <Text style={index === 0 ? styles.primaryLabel : styles.secondaryLabel}>
                  {choice ?? t('home.workflows.continue', 'Continue')}
                </Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
    </View>
  )
}
