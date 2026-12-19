// Non-comment Activity event and worker lines on mobile (status moves, edits, links, snoozes, workers).
import { useCallback, useState } from 'react'
import { Platform, Pressable, Text, View, type HostInstance } from 'react-native'
import { ChevronDown } from 'lucide-react-native'
import {
  botItemWorkerStopReason,
  type BotItemActivityEntry
} from '../../../../src/shared/bots/bot-item-activity'
import { isBotItemSessionWord } from '../../../../src/shared/bots/bot-item-session-ref'
import { botItemActorName } from '../../../../src/shared/bots/bot-item-actor-name'
import type { Bot } from '../../../../src/shared/bot-types'
import { linkedWaitsOnly } from '../../../../src/shared/automations/item-wait-events'
import type { BotItem, BotItemEvent } from '../../../../src/shared/bots/bot-items'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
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
        style={styles.inline}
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
            links: Array.isArray(data.links)
              ? data.links
                  .map((word: unknown) =>
                    isBotItemSessionWord(String(word))
                      ? t('bots.items.link.sessionName', 'Agent session')
                      : word
                  )
                  .join(', ')
              : ''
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

export function MobileBotItemWorkerLine({
  entry,
  actor
}: {
  entry: Extract<BotItemActivityEntry, { kind: 'worker' }>
  actor: string
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const name = entry.link.title ?? entry.link.ref
  const title = <Text style={styles.actor}>{name}</Text>
  const started =
    entry.phase === 'started'
      ? t(
          'bots.items.activity.startedAfterActor',
          `· ${t('bots.items.activity.workerStarted', 'Worker started:')}`,
          { fallbackLng: false }
        )
      : null
  const label = started === null ? undefined : `${actor} ${started} ${name}`
  const setWebTitle = useCallback(
    (node: HostInstance | null) => {
      if (node instanceof HTMLElement && label !== undefined) {
        node.title = label
      }
    },
    [label]
  )
  if (started !== null) {
    return (
      <Text
        numberOfLines={1}
        accessibilityLabel={label}
        ref={Platform.OS === 'web' ? setWebTitle : undefined}
        style={styles.line}
      >
        <Text style={styles.actor}>{actor}</Text> {started} {title}
      </Text>
    )
  }
  const failed = entry.link.state === 'failed' || entry.link.state === 'stopped'
  const reason = botItemWorkerStopReason(entry.link)
  return (
    <View>
      <Text style={styles.line}>
        {failed
          ? t('bots.items.activity.workerFailed', 'Worker stopped:')
          : t('bots.items.activity.workerFinished', 'Worker finished:')}{' '}
        {title}
        {reason ? ` - ${reason}` : null}
      </Text>
      {entry.link.report ? (
        <Text style={styles.line} numberOfLines={2}>
          {entry.link.report.subject}
        </Text>
      ) : null}
    </View>
  )
}
