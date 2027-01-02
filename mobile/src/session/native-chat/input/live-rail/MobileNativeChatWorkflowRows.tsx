import { useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { Check, ChevronRight, X } from 'lucide-react-native'
import { MobileNativeChatStopCircle, STOP_CIRCLE_SIZE } from './MobileNativeChatStopCircle'
import { AGENT_STATE_DOT_SIZE } from '../../../../agents/presentation/AgentStateDot'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { feedback, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileBackgroundTaskSay } from '../tasks/mobile-background-task-copy'
import type {
  WorkflowRunAgent,
  WorkflowRunAgentState,
  WorkflowRunPhase,
  WorkflowRunPhaseState
} from '#shared/agent-status/presentation/workflow-run-view'
import { formatAgentToolPreviewLine } from '#shared/agent-status/presentation/agent-tool-preview'
import { formatContextTokenCount } from '#shared/native-chat/native-chat-context-usage-summary'
import { subagentEntryRunsOn } from '#shared/native-chat/transcript/subagents/native-chat-subagent-entry-detail'
import { mobileNativeChatSessionOptionSay } from '../session-options/native-chat-session-option-copy'
import { mobileNativeChatSubagentGroupSay } from '../../transcript/messages/native-chat-subagent-group-copy'
import { liveRailClock } from './mobile-native-chat-live-rail-copy'
import { ElapsedTime } from './mobile-native-chat-running-sheet-clock'
import type { LiveRailWorkflow } from './mobile-native-chat-live-rail-model'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'

type MarkState = WorkflowRunPhaseState | WorkflowRunAgentState

function stateWord(t: Translate, state: MarkState): string {
  switch (state) {
    case 'failed':
      return t('chat.liveRail.workflowFailed', 'Failed')
    case 'running':
      return t('chat.liveRail.workflowRunning', 'Running')
    case 'queued':
      return t('chat.liveRail.workflowQueued', 'Queued')
    case 'stopped':
      return t('chat.liveRail.workflowStopped', 'Stopped')
    case 'unknown':
      return t('chat.liveRail.workflowUnknown', 'Status unknown')
    case 'not-run':
      return t('chat.liveRail.workflowNotRun', 'Not run')
    case 'done':
      return t('chat.liveRail.workflowDone', 'Done')
  }
}

/** Still marks, told apart by shape: a dot runs, a check is done, a cross failed, a ring is any other state. */
function Mark({ state }: { state: MarkState }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  if (state === 'done' || state === 'failed') {
    const Shape = state === 'done' ? Check : X
    return (
      <View importantForAccessibility="no" style={styles.markBox}>
        <Shape
          size={AGENT_STATE_DOT_SIZE}
          strokeWidth={3}
          color={state === 'done' ? colors.statusGreen : colors.statusRed}
        />
      </View>
    )
  }
  return (
    <View importantForAccessibility="no" style={styles.markBox}>
      <View
        style={[
          styles.mark,
          state === 'running'
            ? { backgroundColor: colors.statusAmber }
            : { borderWidth: 1.5, borderColor: colors.textMuted }
        ]}
      />
    </View>
  )
}

function failedWords(t: Translate, count: number): string {
  return t('chat.liveRail.failedCount', '{{count}} failed', { count })
}

/** What it does now, then what it runs on and has used, as desktop's second line. */
function agentDetail(t: Translate, agent: WorkflowRunAgent): string {
  return [
    agent.state === 'running'
      ? formatAgentToolPreviewLine(
          { toolName: agent.toolName, toolInput: agent.activity },
          false,
          true
        )
      : null,
    subagentEntryRunsOn(agent, mobileNativeChatSessionOptionSay(t)),
    agent.tokens
      ? mobileNativeChatSubagentGroupSay(t)('tokens', {
          value0: formatContextTokenCount(agent.tokens)
        })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
}

function agentTime(agent: WorkflowRunAgent): ReactNode {
  if (agent.state === 'running') {
    return agent.startedAt === undefined ? null : <ElapsedTime startedAt={agent.startedAt} host />
  }
  return agent.durationMs !== undefined ? liveRailClock(agent.durationMs) : null
}

function Agent({ agent }: { agent: WorkflowRunAgent }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const detail = agentDetail(t, agent)
  return (
    <View
      accessible
      accessibilityLabel={[
        agent.label,
        stateWord(t, agent.state),
        // A running clock is left out: it would be read again every second.
        agent.state === 'running' ? null : agentTime(agent),
        agent.error || detail
      ]
        .filter(Boolean)
        .join(', ')}
      style={styles.agent}
    >
      <View style={styles.agentMark}>
        <Mark state={agent.state} />
      </View>
      <View style={styles.words}>
        <View style={styles.line}>
          <Text style={styles.agentLabel} numberOfLines={1}>
            {agent.label}
          </Text>
          <Text style={styles.meta}>
            {agent.state === 'running' || agent.state === 'done'
              ? (agentTime(agent) ?? stateWord(t, agent.state))
              : [stateWord(t, agent.state), agentTime(agent)].filter(Boolean).join(' · ')}
          </Text>
        </View>
        {agent.error ? (
          <Text style={styles.red} selectable>
            {agent.error}
          </Text>
        ) : detail ? (
          <Text style={styles.meta} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
    </View>
  )
}

function Phase({ phase }: { phase: WorkflowRunPhase }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const [chosen, setChosen] = useState<boolean | null>(null)
  const [showAll, setShowAll] = useState(false)
  // Nothing to open, as on desktop.
  const empty = phase.total === 0
  const open = !empty && (chosen ?? phase.autoOpen)
  const unlisted = phase.hidden - phase.rest.length
  const title =
    phase.index === null
      ? t('chat.liveRail.workflowAgents', 'Agents')
      : phase.title ||
        t('chat.liveRail.workflowPhaseNumber', 'Phase {{number}}', { number: phase.index })
  return (
    <View>
      <Pressable
        accessibilityRole={empty ? undefined : 'button'}
        accessibilityState={empty ? undefined : { expanded: open }}
        aria-expanded={empty ? undefined : open}
        disabled={empty}
        accessibilityLabel={[
          title,
          stateWord(t, phase.state),
          empty ? null : `${phase.done}/${phase.total}`,
          phase.failed ? failedWords(t, phase.failed) : null
        ]
          .filter(Boolean)
          .join(', ')}
        style={({ pressed }) => [styles.phase, pressed && styles.pressed]}
        onPress={() => setChosen(!open)}
      >
        {empty ? (
          <View style={styles.chevronSpace} />
        ) : (
          <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={90}>
            <ChevronRight size={14} color={colors.textMuted} />
          </DisclosureChevron>
        )}
        <Mark state={phase.state} />
        <Text style={styles.phaseTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.meta}>
          {empty ? stateWord(t, phase.state) : `${phase.done}/${phase.total}`}
        </Text>
        {phase.failed ? <Text style={styles.red}>{failedWords(t, phase.failed)}</Text> : null}
      </Pressable>
      {open ? phase.agents.map((agent) => <Agent key={agent.index} agent={agent} />) : null}
      {open && phase.rest.length > 0 ? (
        <>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showAll }}
            aria-expanded={showAll}
            style={({ pressed }) => [styles.moreButton, pressed && styles.pressed]}
            onPress={() => {
              // Asking for more keeps the phase open after it finishes.
              setChosen(true)
              setShowAll(!showAll)
            }}
          >
            <DisclosureChevron expanded={showAll} collapsedDeg={0} expandedDeg={90}>
              <ChevronRight size={14} color={colors.textMuted} />
            </DisclosureChevron>
            <Text style={styles.meta}>
              {t('chat.liveRail.workflowMore', '+{{count}} more', { count: phase.rest.length })}
            </Text>
          </Pressable>
          {showAll ? phase.rest.map((agent) => <Agent key={agent.index} agent={agent} />) : null}
        </>
      ) : null}
      {open && unlisted > 0 ? (
        <Text style={styles.more}>
          {t('chat.liveRail.workflowNotListed', '{{count}} more not listed', { count: unlisted })}
        </Text>
      ) : null}
    </View>
  )
}

/** One workflow run in the sheet: its progress, opening into phases and their agents. */
export function MobileNativeChatWorkflowRows({
  workflow,
  stopping,
  onStop
}: {
  workflow: LiveRailWorkflow
  stopping: boolean
  onStop: (taskId?: string) => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const { run } = workflow
  const [open, setOpen] = useState(false)
  const stopId = workflow.task?.stopId ?? null
  const ending =
    run.state === 'failed'
      ? t('chat.liveRail.workflowRunFailed', 'Run failed')
      : run.state === 'stopped' || run.state === 'unknown'
        ? stateWord(t, run.state)
        : null
  const waiting = workflow.waiting ? mobileBackgroundTaskSay(t)('stateWaiting') : null
  // A running run reads as its current phase, with that phase's counts.
  const current = run.current
  const position = current
    ? t('chat.liveRail.workflowPhasePosition', 'Phase {{position}}/{{phases}}', {
        position: current.position,
        phases: current.count
      })
    : null
  const { done, total } = current ?? run
  const progress = [waiting, position, current?.title, `${done}/${total}`, ending]
    .filter(Boolean)
    .join(' · ')
  const failed = run.failed ? failedWords(t, run.failed) : null
  const mark: MarkState = run.state === 'done' && run.failed ? 'failed' : run.state
  return (
    <View>
      <View style={styles.run}>
        <View style={styles.slot}>
          <Mark state={mark} />
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          aria-expanded={open}
          accessibilityLabel={[
            workflow.title,
            waiting,
            position,
            current?.title,
            t('chat.liveRail.workflowProgress', '{{done}} of {{total}} dispatched agents done', {
              done,
              total
            }),
            ending,
            failed
          ]
            .filter(Boolean)
            .join(', ')}
          style={({ pressed }) => [styles.head, pressed && styles.pressed]}
          onPress={() => setOpen(!open)}
        >
          <View style={styles.words}>
            <Text style={styles.title} numberOfLines={2}>
              {workflow.title}
            </Text>
            <Text style={styles.meta} numberOfLines={2}>
              {progress}
              {failed ? <Text style={styles.red}> · {failed}</Text> : null}
            </Text>
          </View>
          <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={90}>
            <ChevronRight size={18} color={colors.textMuted} />
          </DisclosureChevron>
        </Pressable>
        <View style={styles.button}>
          {stopId ? (
            <MobileNativeChatStopCircle
              accessibilityLabel={mobileBackgroundTaskSay(t)('stopTask', {
                value0: workflow.title
              })}
              pending={stopping}
              onPress={() => onStop(stopId)}
            />
          ) : null}
        </View>
      </View>
      {open ? (
        <View style={styles.tree}>
          {workflow.error ? (
            <Text style={[styles.red, styles.runError]} selectable>
              {workflow.error}
            </Text>
          ) : null}
          {run.phases.map((phase) => (
            <Phase key={phase.index ?? 'unphased'} phase={phase} />
          ))}
        </View>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  run: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: spacing.lg,
    paddingRight: spacing.md,
    paddingVertical: spacing.sm
  },
  slot: { width: 20, alignItems: 'center' },
  head: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  words: { flex: 1, minWidth: 0 },
  button: { width: STOP_CIRCLE_SIZE, alignItems: 'center' },
  pressed: { opacity: feedback.pressedOpacity },
  title: { color: colors.textPrimary, fontSize: 16, lineHeight: 21, fontWeight: '500' },
  // Back out of the tree's indent to the row title's edge.
  runError: { marginLeft: spacing.lg + 20 + spacing.md - (spacing.xl + spacing.lg) },
  tree: {
    paddingLeft: spacing.xl + spacing.lg,
    paddingRight: spacing.lg,
    paddingBottom: spacing.sm
  },
  phase: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  phaseTitle: { flex: 1, minWidth: 0, color: colors.textPrimary, fontSize: 15 },
  agent: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingLeft: spacing.xl,
    paddingVertical: spacing.xs
  },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  agentLabel: { flex: 1, minWidth: 0, color: colors.textPrimary, fontSize: 14, lineHeight: 18 },
  meta: { color: colors.textMuted, fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'] },
  red: { color: colors.statusRed, fontSize: 13, lineHeight: 18 },
  more: {
    color: colors.textMuted,
    fontSize: 13,
    paddingLeft: spacing.xl,
    paddingBottom: spacing.xs
  },
  moreButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.xl
  },
  chevronSpace: { width: 14 },
  // The first text line's height, so a wrapped error leaves the mark beside the label.
  agentMark: { height: 18, justifyContent: 'center' },
  markBox: {
    width: AGENT_STATE_DOT_SIZE,
    height: AGENT_STATE_DOT_SIZE,
    alignItems: 'center',
    justifyContent: 'center'
  },
  mark: { width: 8, height: 8, borderRadius: 4 }
}))
