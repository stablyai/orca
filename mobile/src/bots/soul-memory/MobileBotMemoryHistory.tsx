// Memory › History: every change to MEMORY.md by day, newest first; open one to see its lines and Undo it.
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import {
  ChevronDown,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  type LucideIcon
} from 'lucide-react-native'
import type { BotMemoryHistoryView } from '#shared/bots/soul-memory/bot-memory-history'
import {
  botMemoryHistoryAuthor,
  botMemoryHistoryKind,
  botMemoryHistoryRows,
  botMemoryHistorySummary,
  type BotMemoryHistoryKind
} from '#shared/bots/soul-memory/bot-memory-history-copy'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import {
  LIST_LEADING_INSET,
  LIST_ROW_PADDING,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { isMobileMethodUnavailableError } from '../../transport/rpc/mobile-method-unavailable'
import { readAcrossReconnect } from '../../transport/rpc/read-across-reconnect'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileBotTextButton } from '../core/MobileBotTextButton'
import { isBotWishGone } from '../wishes/bot-wish-operations'
import { botMemoryHistory, botMemoryUndo, botSoulHistory } from './bot-memory-operations'
import type { MemoryActions } from './MobileBotMemory'
import { MobileBotChangedLines } from './MobileBotChangedLines'
import { DisclosureChevron } from '../../components/list/DisclosureChevron'

const ICONS: Record<BotMemoryHistoryKind, LucideIcon> = {
  'tidy-up': Sparkles,
  undo: RotateCcw,
  edit: Pencil,
  forget: Minus,
  add: Plus
}

function dayLabel(
  t: ReturnType<typeof useMobileTranslation>,
  intlLocale: string,
  at: number,
  now: Date
): string {
  const year = now.getFullYear()
  const month = now.getMonth()
  const day = now.getDate()
  if (at >= new Date(year, month, day).getTime()) {
    return t('settings.bots.memoryHistory.today', 'Today')
  }
  // Yesterday can span 23 or 25 hours when the clocks change.
  if (at >= new Date(year, month, day - 1).getTime()) {
    return t('settings.bots.memoryHistory.yesterday', 'Yesterday')
  }
  return new Intl.DateTimeFormat(intlLocale, { month: 'short', day: 'numeric' }).format(at)
}

function HistoryRow(props: {
  row: BotMemoryHistoryView
  soul: boolean
  open: boolean
  disabled: boolean
  onToggle: () => void
  onUndo: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { row } = props
  const Icon = ICONS[botMemoryHistoryKind(row)]
  const time = new Intl.DateTimeFormat(intlLocale, {
    hour: 'numeric',
    minute: '2-digit'
  }).format(row.at)
  // The desktop's tidy-up line explains Undo; on a phone row the name is enough.
  const author =
    row.by.kind === 'tidy-up' && row.undoable
      ? t('bots.memoryHistory.tidyUp', 'Tidy-up')
      : botMemoryHistoryAuthor(t, row)
  return (
    <View>
      <ListRow
        leading={
          <View style={styles.mark}>
            <Icon size={13} color={colors.textSecondary} strokeWidth={2.4} />
          </View>
        }
        title={botMemoryHistorySummary(t, row)}
        wrapTitle
        subtitle={`${author} · ${time}`}
        subtitleLines={0}
        accessory={
          <DisclosureChevron expanded={props.open} collapsedDeg={0} expandedDeg={180}>
            <ChevronDown size={16} color={colors.textMuted} strokeWidth={2.2} />
          </DisclosureChevron>
        }
        onPress={props.onToggle}
      />
      {props.open ? (
        <View style={styles.opened}>
          <MobileBotChangedLines rows={botMemoryHistoryRows(row.change, props.soul)} />
          {row.undoable ? (
            <View style={styles.undo}>
              <MobileBotTextButton
                label={t('settings.bots.memoryHistory.undoAction', 'Undo')}
                accent
                disabled={props.disabled}
                onPress={props.onUndo}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  )
}

/** Reads the history again whenever `version` (MEMORY.md as last read) changes. */
export function MobileBotMemoryHistory(props: {
  client: RpcClient | null
  botId: string
  version: string
  disabled: boolean
  /** None: the soul's history, which has no Undo and shows only once there is some. */
  actions: MemoryActions | null
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { client, botId, version } = props
  const soul = props.actions === null
  // Days are named as of the load.
  const [loaded, setLoaded] = useState<{ rows: BotMemoryHistoryView[]; now: Date } | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  // An Undo writes a row even when the file it reads back is byte for byte the same.
  const [again, setAgain] = useState(0)
  const reread = () => setAgain((count) => count + 1)
  useEffect(() => {
    if (!client) {
      return
    }
    const reading = new AbortController()
    const { signal } = reading
    const history = soul ? botSoulHistory : botMemoryHistory
    readAcrossReconnect(client, () => history.request(client, { botId }), signal)
      .then((reply) =>
        // An older host keeps none, and who may not decide the requests has none.
        soul &&
        !reply.ok &&
        (isBotWishGone(reply) ||
          isMobileMethodUnavailableError(reply.error.code, reply.error.message))
          ? []
          : history.interpret(reply).rows
      )
      .then(
        (rows) => {
          if (!signal.aborted) {
            setLoaded({ rows, now: new Date() })
            setFailed(false)
          }
        },
        () => signal.aborted || setFailed(true)
      )
    return () => reading.abort()
  }, [client, botId, soul, version, again])

  const undo = (id: string) =>
    props.actions?.run(async (rpc) => {
      const reply = botMemoryUndo.interpret(
        await botMemoryUndo.request(rpc, { botId, id }, { failWhenDisconnected: true })
      )
      reread()
      if (!reply.undone) {
        props.actions?.showToast(
          t(
            'settings.bots.memoryHistory.nothingToUndo',
            'Nothing left to undo: those lines changed since.'
          )
        )
      }
    })

  if (loaded === null) {
    if (failed && !soul) {
      return (
        <SettingsNote>{t('bots.errors.generic', 'Something went wrong. Try again.')}</SettingsNote>
      )
    }
    return failed ? (
      <MobileStateView
        title={t('bots.homeFile.readFailed', 'Couldn’t read {{name}}', {
          name: t('bots.memory.tabHistory', 'History')
        })}
        action={{ label: t('bots.homeFile.retry', 'Retry'), onPress: reread }}
      />
    ) : null
  }
  if (soul && loaded.rows.length === 0) {
    return null
  }
  if (loaded.rows.length === 0) {
    return <SettingsNote>{t('settings.bots.memoryHistory.empty', 'No changes yet.')}</SettingsNote>
  }
  const groups: { day: string; rows: BotMemoryHistoryView[] }[] = []
  for (const row of loaded.rows) {
    const day = dayLabel(t, intlLocale, row.at, loaded.now)
    const last = groups.at(-1)
    if (last && last.day === day) {
      last.rows.push(row)
    } else {
      groups.push({ day, rows: [row] })
    }
  }
  return (
    <>
      {soul ? (
        <SectionHeader variant="prominent" title={t('bots.memory.tabHistory', 'History')} />
      ) : null}
      {groups.map((group) => (
        <View key={group.day}>
          <SectionHeader title={group.day} first={soul && group === groups[0]} />
          <ListGroup separatorInset={LIST_LEADING_INSET}>
            {group.rows.map((row) => (
              <HistoryRow
                key={row.id}
                row={row}
                soul={soul}
                open={open === row.id}
                disabled={props.disabled}
                onToggle={() => setOpen(open === row.id ? null : row.id)}
                onUndo={() => void undo(row.id)}
              />
            ))}
          </ListGroup>
        </View>
      ))}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  mark: {
    width: 20,
    height: 20,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  opened: {
    paddingLeft: LIST_LEADING_INSET,
    paddingRight: LIST_ROW_PADDING,
    paddingBottom: spacing.md,
    gap: spacing.sm
  },
  // The text button's own inset, so Undo lines up with the lines above it.
  undo: { flexDirection: 'row', marginLeft: -spacing.xs }
}))
