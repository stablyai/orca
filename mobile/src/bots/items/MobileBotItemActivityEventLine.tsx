// Non-comment Activity event and worker lines on mobile (status moves, edits, links, snoozes, workers).
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import {
  botItemWorkerMs,
  botItemWorkerStatus,
  botItemWorkerStopReason,
  type BotItemActivityEntry,
  type BotItemWorkerStatus
} from '#shared/bots/items/bot-item-activity'
import { botItemActorName } from '#shared/bots/items/bot-item-actor-name'
import type { Bot } from '#shared/bot-types'
import { linkedWaitsOnly } from '#shared/automations/item-wait-events'
import type { BotItem, BotItemEvent } from '#shared/bots/items/bot-items'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { AgentStateDot } from '../../agents/presentation/AgentStateDot'
import { useSharedNowSnapshot } from '../../hooks/use-now'
import type { Translate } from '../../i18n/mobile-i18n'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { pressedStyle } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { AgentDotState } from '../../worktree/agent-lineage/agent-row-display'
import { fieldName, statusWord, str } from './bot-item-activity-words'
import { formatPhoneSnoozeTime } from './bot-item-snooze-time'
import { styles as stylesSheet } from './mobile-bot-item-activity-styles'
import { mobileBotItemCommentWords } from './MobileBotItemCommentAttachments'
import { MobileItemWaitEndedLine, MobileItemWaitSetLine } from './MobileItemWaitLines'

/** "changed done means ⌄": the before and after open on tap, as on the desktop. */
function FieldChange({ by, field, change }: { by: string; field: string; change: unknown }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const diff: { from?: unknown; to?: unknown } =
    typeof change === 'object' && change !== null ? change : {}
  return (
    <View>
      <Pressable
        onPress={() => setOpen(!open)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        style={({ pressed }) => [styles.inline, pressed && pressedStyle]}
      >
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
          {t('bots.items.activity.changed', 'changed {{field}}', { field: fieldName(field, t) })}
        </Text>
        {/* Rotate a View around the icon: a style on the icon turns its path out of its own box. */}
        <View style={open ? undefined : styles.chevronClosed}>
          <ChevronDown size={12} color={colors.textMuted} />
        </View>
      </Pressable>
      {open ? (
        <View style={styles.diff}>
          {str(diff.from) ? <Text style={styles.removed}>{str(diff.from)}</Text> : null}
          {str(diff.to) ? <Text style={styles.added}>{str(diff.to)}</Text> : null}
        </View>
      ) : null}
    </View>
  )
}

export function MobileBotItemEventLine({
  event,
  item,
  viewer
}: {
  event: BotItemEvent
  item: BotItem
  viewer?: Pick<Bot, 'shareViewer'>
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const by = botItemActorName(event, item, t, viewer)
  const { data } = event
  switch (event.kind) {
    case 'commented':
      return <Text style={styles.line}>{mobileBotItemCommentWords(data)}</Text>
    case 'edited': {
      const fields = typeof data.fields === 'object' && data.fields !== null ? data.fields : {}
      return (
        <>
          {Object.entries(fields).map(([field, change]) => (
            <FieldChange key={field} by={by} field={field} change={change} />
          ))}
        </>
      )
    }
    case 'status': {
      const note = str(data.note)
      const closed = (value: unknown) => value === 'done' || value === 'canceled'
      const reopened = closed(data.from) && !closed(data.to)
      return (
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
          {data.to === 'done'
            ? t('bots.items.activity.closed', 'marked this done')
            : data.to === 'canceled'
              ? t('bots.items.activity.canceled', 'canceled this')
              : reopened
                ? t('bots.items.activity.reopened', 'reopened this')
                : t('bots.items.activity.moved', 'moved this to')}
          {closed(data.to) || reopened ? null : (
            <>
              {' '}
              <Text style={styles.actor}>{statusWord(data.to, t)}</Text>
            </>
          )}
          {note ? `: ${note}` : null}
        </Text>
      )
    }
    case 'made':
      return (
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
          {data.status === 'needs_you'
            ? t('bots.items.activity.madeNeedsYou', 'added this item as Needs you')
            : t('bots.items.activity.made', 'added this item')}
        </Text>
      )
    case 'linked': {
      const waits = linkedWaitsOnly(data)
      return waits ? (
        <MobileItemWaitSetLine by={by} automations={waits} />
      ) : (
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
          {t('bots.items.activity.linked', 'linked {{links}}', {
            links: Array.isArray(data.links) ? data.links.join(', ') : ''
          })}
        </Text>
      )
    }
    case 'wait_ended':
      return <MobileItemWaitEndedLine data={data} />
    case 'snoozed':
      return (
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
          {typeof data.until === 'number'
            ? t('bots.items.activity.snoozed', 'snoozed this until {{when}}', {
                when: formatPhoneSnoozeTime(data.until, event.at, intlLocale)
              })
            : t('bots.items.activity.snoozedBare', 'snoozed this')}
        </Text>
      )
    case 'unsnoozed':
      // Ended early by a new question, a close or the owner's own move: the next line says which.
      return data.early ? (
        <Text style={styles.line}>
          {t('bots.items.activity.snoozeEnded', 'Back from snooze early')}
        </Text>
      ) : (
        <Text style={styles.line}>
          <Text style={styles.actor}>{by}</Text>{' '}
          {t('bots.items.activity.unsnoozed', 'unsnoozed this')}
        </Text>
      )
    case 'reassigned':
      return null
  }
}

type WorkerLink = Extract<BotItemActivityEntry, { kind: 'worker' }>['link']

function workerStatusLabel(status: BotItemWorkerStatus, t: Translate): string {
  switch (status) {
    case 'working':
      return t('bots.items.activity.workerStatus.working', 'In progress')
    case 'completed':
      return t('bots.items.activity.workerStatus.completed', 'Completed')
    case 'failed':
      return t('bots.items.activity.workerStatus.failed', 'Failed')
    case 'stopped':
      return t('bots.items.activity.workerStatus.stopped', 'Stopped')
    case 'unknown':
      return t('bots.items.activity.workerStatus.unknown', 'Status unknown')
  }
}

const WORKER_DOTS = {
  working: 'working',
  completed: 'done',
  failed: 'failed',
  stopped: 'interrupted',
  unknown: 'unverifiable'
} as const satisfies Record<BotItemWorkerStatus, AgentDotState>

export function MobileBotItemWorkerLine({ link }: { link: WorkerLink }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const status = botItemWorkerStatus(link)
  const ms = useSharedNowSnapshot(1_000, (now) => botItemWorkerMs(link, now), status === 'working')
  const label = workerStatusLabel(status, t)
  const outcome = botItemWorkerStopReason(link) ?? link.report?.subject
  return (
    <View>
      <Text style={[styles.line, styles.actor]} numberOfLines={2}>
        {link.title ?? link.ref}
      </Text>
      <View style={styles.workerStatus}>
        <AgentStateDot state={WORKER_DOTS[status]} decorative />
        <Text style={styles.line}>
          {ms === null ? label : `${label} · ${formatNativeChatDuration(ms / 1000, t)}`}
        </Text>
      </View>
      {outcome ? (
        <Text style={styles.line} numberOfLines={3}>
          {outcome}
        </Text>
      ) : null}
    </View>
  )
}
