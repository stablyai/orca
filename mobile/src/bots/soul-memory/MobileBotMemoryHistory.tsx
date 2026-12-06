// Memory › History: every change to MEMORY.md by day, newest first; open one to see its lines and Undo it.
import { useEffect, useState } from 'react'
import {
  ChevronDown,
  ChevronUp,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  type LucideIcon
} from 'lucide-react-native'
import type { BotMemoryHistoryView } from '../../../../src/shared/bots/bot-memory-history'
import {
  botMemoryHistoryAuthor,
  botMemoryHistoryKind,
  botMemoryHistoryLine,
  botMemoryHistorySummary,
  type BotMemoryHistoryKind
} from '../../../../src/shared/bots/bot-memory-history-copy'
import { LIST_LEADING_INSET, ListGroup, ListRow } from '../../components/list/ListGroup'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileBotTextButton } from '../MobileBotTextButton'
import { botMemoryHistory, botMemoryUndo } from './bot-memory-operations'
import type { MemoryActions } from './MobileBotMemory'

const DAY_MS = 24 * 60 * 60 * 1000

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
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (at >= today) {
    return t('settings.bots.memoryHistory.today', 'Today')
  }
  if (at >= today - DAY_MS) {
    return t('settings.bots.memoryHistory.yesterday', 'Yesterday')
  }
  return new Intl.DateTimeFormat(intlLocale, { month: 'short', day: 'numeric' }).format(at)
}

function HistoryRow(props: {
  row: BotMemoryHistoryView
  open: boolean
  disabled: boolean
  onToggle: () => void
  onUndo: () => void
}) {
  const colors = useUiColors()
  // Diff lines keep the diff colours.
  const diffColors = useMobileColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { row } = props
  const KindIcon = ICONS[botMemoryHistoryKind(row)]
  const time = new Intl.DateTimeFormat(intlLocale, {
    hour: 'numeric',
    minute: '2-digit'
  }).format(row.at)
  const Chevron = props.open ? ChevronUp : ChevronDown
  // The desktop's tidy-up line explains Undo; on a phone row the name is enough.
  const author =
    row.by.kind === 'tidy-up' && row.undoable
      ? t('bots.memoryHistory.tidyUp', 'Tidy-up')
      : botMemoryHistoryAuthor(t, row)
  return (
    <View>
      <ListRow
        leading={
          <View className="size-5 items-center justify-center rounded-full bg-fill">
            <Icon icon={KindIcon} size={16} color={colors.mutedForeground} />
          </View>
        }
        title={botMemoryHistorySummary(t, row)}
        wrapTitle
        subtitle={`${author} · ${time}`}
        subtitleLines={2}
        accessory={<Icon icon={Chevron} size={16} color={colors.mutedForeground} />}
        onPress={props.onToggle}
      />
      {props.open ? (
        // Under the row's text: the old row's 52 leading inset.
        <View className="gap-2 pr-4 pb-3 pl-13">
          <View className="overflow-hidden rounded-sm">
            {row.change.removed.map((entry) => (
              <Text
                key={`-${entry.line}`}
                variant="mono"
                className="px-2 py-0.5"
                style={{ backgroundColor: diffColors.diffDeletedBg }}
              >
                {`− ${botMemoryHistoryLine(entry)}`}
              </Text>
            ))}
            {row.change.added.map((entry) => (
              <Text
                key={`+${entry.line}`}
                variant="mono"
                className="px-2 py-0.5"
                style={{ backgroundColor: diffColors.diffAddedBg }}
              >
                {`+ ${botMemoryHistoryLine(entry)}`}
              </Text>
            ))}
          </View>
          {row.undoable ? (
            // Tertiary Undo's own inset, so its label lines up with the lines above it.
            <View className="-ml-1 flex-row">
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
  actions: MemoryActions
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { client, botId, version } = props
  // Days are named as of the load.
  const [loaded, setLoaded] = useState<{ rows: BotMemoryHistoryView[]; now: Date } | null>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  // An Undo writes a row even when the file it reads back is byte for byte the same.
  const [undone, setUndone] = useState(0)
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    botMemoryHistory
      .request(client, { botId })
      .then((reply) => botMemoryHistory.interpret(reply).rows)
      .then(
        (rows) => {
          if (live) {
            setLoaded({ rows, now: new Date() })
            setFailed(false)
          }
        },
        () => live && setFailed(true)
      )
    return () => {
      live = false
    }
  }, [client, botId, version, undone])

  const undo = (id: string) =>
    props.actions.run(async (rpc) => {
      const reply = botMemoryUndo.interpret(
        await botMemoryUndo.request(rpc, { botId, id }, { failWhenDisconnected: true })
      )
      setUndone((count) => count + 1)
      if (!reply.undone) {
        props.actions.showToast(
          t(
            'settings.bots.memoryHistory.nothingToUndo',
            'Nothing left to undo: those lines changed since.'
          )
        )
      }
    })

  if (loaded === null) {
    return failed ? (
      <SettingsNote>{t('bots.errors.generic', 'Something went wrong. Try again.')}</SettingsNote>
    ) : null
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
      {groups.map((group) => (
        <View key={group.day}>
          <View className="px-4 pt-6 pb-2">
            <Text variant="footnote" tone="muted" accessibilityRole="header" numberOfLines={1}>
              {group.day}
            </Text>
          </View>
          <ListGroup separatorInset={LIST_LEADING_INSET}>
            {group.rows.map((row) => (
              <HistoryRow
                key={row.id}
                row={row}
                open={open === row.id}
                disabled={props.disabled}
                onToggle={() => setOpen(open === row.id ? null : row.id)}
                onUndo={() => undo(row.id)}
              />
            ))}
          </ListGroup>
        </View>
      ))}
    </>
  )
}
