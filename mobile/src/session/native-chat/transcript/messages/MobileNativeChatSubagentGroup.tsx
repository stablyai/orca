import { useMemo, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ArrowUpRight } from 'lucide-react-native'
import { useMobileNativeChatOpenSubagent } from './mobile-native-chat-open-subagent'
import {
  nativeChatSubagentGroupHeader,
  subagentStateLabel
} from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-group-header'
import { formatContextTokenCount } from '../../../../../../src/shared/native-chat/native-chat-context-usage-summary'
import { mobileNativeChatSubagentGroupSay } from './native-chat-subagent-group-copy'
import { mobileNativeChatSessionOptionSay } from '../../input/session-options/native-chat-session-option-copy'
import {
  normalizeSubagentState,
  subagentWorkStartedAt
} from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import {
  subagentEntryDetail,
  subagentEntryRunsOn,
  subagentGivenName,
  subagentMessageText,
  subagentRoleLabel
} from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-entry-detail'
import type {
  NativeChatSubagentEntry,
  NativeChatSubagentGroupBlock
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatElapsed } from './MobileNativeChatElapsed'
import { MobileNativeChatSubagentSheet } from './MobileNativeChatSubagentSheet'
import { formatNativeChatDuration } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import { mobileNativeChatFirstSentence } from '../tool-results/mobile-native-chat-step-words'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatEventName, MobileNativeChatEventRow } from './MobileNativeChatEventRow'

/** What it is doing or said, then its role, where it runs and its tokens; null when it has none. */
function subagentDetails(
  agent: NativeChatSubagentEntry,
  t: Translate
): { text: string; markdown: boolean; facts: string } | null {
  const working = normalizeSubagentState(agent.state) === 'working'
  // What it said keeps its Markdown, links included; what it is doing is plain.
  const text = (working ? subagentEntryDetail(agent) : agent.lastMessage?.trim()) ?? ''
  const facts = [
    subagentRoleLabel(agent.agentType, t),
    subagentEntryRunsOn(agent, mobileNativeChatSessionOptionSay(t)),
    typeof agent.tokens === 'number'
      ? mobileNativeChatSubagentGroupSay(t)('tokens', {
          value0: formatContextTokenCount(agent.tokens)
        })
      : null
  ]
    .filter(Boolean)
    .join(' · ')
  return text || facts ? { text, markdown: !working, facts } : null
}

/** One subagent as one line: its name, its result muted beside it once it finished, and its running time
 *  or state at the row's end. Tapping opens its whole answer in a sheet, as a step's details do; its
 *  open button opens its own transcript when this chat holds the child's rows. */
function SubagentRow({
  agent,
  listed,
  groupId,
  fontScale
}: {
  agent: NativeChatSubagentEntry
  /** Under a summary that already says these are subagents. */
  listed: boolean
  groupId: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const openSubagent = useMobileNativeChatOpenSubagent()
  const canOpenTranscript = openSubagent?.available.has(agent.id) === true
  const name = subagentGivenName(agent.label)
  const saysKind = !listed || name === '' || name !== agent.label.trim()
  const kind = saysKind ? t('chat.nativeChatToolLine.subagent', 'Subagent') : ''
  const words = [kind, name].filter(Boolean).join(' ')
  const [sheet, setSheet] = useState<'closed' | 'open' | 'closing'>('closed')
  const state = normalizeSubagentState(agent.state)
  // Shown and spoken; null once finished.
  const stateWord =
    state === 'completed'
      ? null
      : state === 'working'
        ? t('chat.liveRail.working', 'Working')
        : state === 'failed'
          ? t('chat.eventRow.failedValue', 'failed')
          : subagentStateLabel(state, 1, 1, mobileNativeChatSubagentGroupSay(t))
  // A token count guarantees sheet content, so other details can wait until it opens.
  const hasTokens = typeof agent.tokens === 'number'
  const needsDetails = !hasTokens || sheet !== 'closed'
  const details = needsDetails ? subagentDetails(agent, t) : null
  const canOpen = hasTokens || details !== null
  const result =
    state === 'working'
      ? null
      : mobileNativeChatFirstSentence(subagentMessageText(agent.lastMessage ?? '') ?? '')
  const workStartedAt = subagentWorkStartedAt(agent)
  // Token and activity updates change the sheet without changing this row's status.
  const value = useMemo(() => {
    if (state === 'working' && workStartedAt !== null) {
      return (
        <>
          {stateWord} ·{' '}
          <MobileNativeChatElapsed startedAt={workStartedAt} settledAt={null} counting />
        </>
      )
    }
    if (stateWord !== null) {
      return stateWord
    }
    return workStartedAt !== null && agent.settledAt !== undefined ? (
      <MobileNativeChatElapsed
        startedAt={workStartedAt}
        settledAt={agent.settledAt}
        counting={false}
      />
    ) : (
      t('chat.eventRow.doneValue', 'done')
    )
  }, [agent.settledAt, state, stateWord, t, workStartedAt])
  const spoken = [words, stateWord].filter(Boolean).join(', ')
  return (
    <>
      <MobileNativeChatEventRow
        testID="subagent-row"
        label={result ? `${spoken}: ${result}` : spoken}
        preview={result}
        value={value}
        valueTone={state === 'failed' ? 'failed' : undefined}
        action={
          canOpenTranscript && openSubagent ? (
            <Pressable
              testID="subagent-open"
              accessibilityRole="button"
              accessibilityLabel={t('chat.subagentGroup.openTranscript', 'Open transcript')}
              hitSlop={{ left: 15, right: 15, top: 5, bottom: 5 }}
              onPress={() => openSubagent.open(agent.id)}
              style={({ pressed }) => pressed && styles.openPressed}
            >
              <ArrowUpRight size={14} color={colors.textMuted} strokeWidth={2} />
            </Pressable>
          ) : undefined
        }
        disclosureKey={`subagent:${groupId}:${agent.id}`}
        fontScale={fontScale}
        onOpen={canOpen ? () => setSheet('open') : undefined}
      >
        {kind ? <Text style={styles.quiet}>{name ? `${kind} ` : kind}</Text> : null}
        {name ? <MobileNativeChatEventName>{name}</MobileNativeChatEventName> : null}
      </MobileNativeChatEventRow>
      {details && sheet !== 'closed' ? (
        <MobileNativeChatSubagentSheet
          visible={sheet === 'open'}
          onClose={() => setSheet('closing')}
          onAfterClose={() => setSheet((current) => (current === 'closing' ? 'closed' : current))}
          title={agent.label}
          subtitle={[
            state === 'failed'
              ? t('chat.toolSheet.failed', 'Failed')
              : state === 'working'
                ? t('chat.eventRow.running', 'Running')
                : state === 'completed'
                  ? t('chat.toolSheet.done', 'Done')
                  : sentenceCase(
                      subagentStateLabel(state, 1, 1, mobileNativeChatSubagentGroupSay(t))
                    ),
            workStartedAt !== null && agent.settledAt !== undefined
              ? formatNativeChatDuration(Math.max(0, (agent.settledAt - workStartedAt) / 1000), t)
              : null
          ]
            .filter(Boolean)
            .join(' · ')}
          text={details.text}
          markdown={details.markdown}
          facts={details.facts}
          fontScale={fontScale}
        />
      ) : null}
    </>
  )
}

/** A turn's subagents under one summary row, closed until the reader opens it; a lone subagent is its
 *  own row. Trust host-recorded child state: a parent turn ending does not prove its children stopped. */
export function MobileNativeChatSubagentGroup({
  block,
  fontScale
}: {
  block: NativeChatSubagentGroupBlock
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const header = useMemo(
    () => nativeChatSubagentGroupHeader(block.agents, mobileNativeChatSubagentGroupSay(t)),
    [block.agents, t]
  )
  if (header.total === 0) {
    return null
  }
  const rows = (
    <View testID="subagent-group" style={styles.group}>
      {block.agents.map((agent) => (
        <SubagentRow
          key={agent.id}
          agent={agent}
          listed={block.agents.length > 1}
          groupId={block.groupId}
          fontScale={fontScale}
        />
      ))}
    </View>
  )
  if (header.total === 1) {
    return rows
  }
  const { working, headline, verdict, alertState, alert, clockStartedAt } = header
  const failed = (alertState ?? header.verdictState) === 'failed'
  const summary = alert === null ? verdict : `${verdict} +${alert}`
  return (
    <MobileNativeChatEventRow
      testID="subagent-summary"
      label={[headline, summary].filter(Boolean).join(', ')}
      disclosureKey={`subagent-roster:${block.groupId}`}
      fontScale={fontScale}
      wordsLines={0}
      details={rows}
    >
      <MobileNativeChatEventName>{headline}</MobileNativeChatEventName>
      {' · '}
      {alert === null ? null : `${verdict} +`}
      <Text style={failed && styles.failed}>{alert ?? verdict}</Text>
      {clockStartedAt !== null ? (
        <>
          {' · '}
          <MobileNativeChatElapsed
            startedAt={clockStartedAt}
            settledAt={header.settledAt}
            counting={working}
          />
        </>
      ) : null}
    </MobileNativeChatEventRow>
  )
}

// One-line rows stack on their own 32 pt pitch.
const stylesSheet = themedStyleSheet((colors) => ({
  group: {},
  quiet: { color: colors.textMuted },
  failed: { color: colors.statusRed },
  openPressed: { opacity: 0.6 }
}))

function sentenceCase(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1)
}
