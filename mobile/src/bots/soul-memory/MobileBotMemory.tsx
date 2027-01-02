// Settings › Memory: the desktop's BotMemoryPanel. What it knows lists MEMORY.md's facts with Quick add,
// Edit and Forget (swipe left, or tap to edit); History lists every change with Undo.
import { useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { Text, View } from 'react-native'
import { FileText, History, Pencil, Plus, Trash2 } from 'lucide-react-native'
import { botMemoryFactLine } from '#shared/bot-memory-fact-line'
import {
  BOT_MEMORY_INDEX_LINE_CAP,
  type BotMemoryFact,
  botMemorySourceLink,
  countBotMemoryLines,
  findBotMemoryFact,
  parseBotMemoryFacts
} from '#shared/bot-memory-lines'
import { botMemoryFactHasWords } from '#shared/bot-memory-quick-add'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { TextField } from '../../components/composer-input/TextField'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import {
  LIST_LEADING_INSET,
  ListGroup,
  ListRow,
  SectionHeader
} from '../../components/list/ListGroup'
import { SwipeRowActions } from '../../components/list/SwipeRowActions'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { SettingsEmptyRow, SettingsSection } from '../../settings/settings-screen-frame'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileBotTextButton } from '../core/MobileBotTextButton'
import { botMemoryEdit, botMemoryForget, interpretBotMemoryEdit } from './bot-memory-operations'
import { MobileBotMemoryHistory } from './MobileBotMemoryHistory'
import type { BotMemoryTopic, BotMemoryTopics } from './use-bot-home-files'

// A file name, never translated.
const MEMORY_FILE = 'MEMORY.md'

/** One change on the host at a time; the file is read again after each. */
export type MemoryActions = {
  run: (change: (client: RpcClient) => Promise<void>) => Promise<boolean>
  busy: boolean
  showToast: (message: string) => void
}

function saveBotMemory(
  actions: MemoryActions,
  t: ReturnType<typeof useMobileTranslation>,
  params: { botId: string; text: string; fact?: string }
): Promise<boolean> {
  return actions.run(async (client) => {
    const { alreadyInMemory } = interpretBotMemoryEdit(
      await botMemoryEdit.request(client, params, { failWhenDisconnected: true }),
      t('settings.bots.memoryNoFact', 'Add some words first.')
    )
    if (alreadyInMemory) {
      actions.showToast(t('settings.bots.memoryAlreadySaved', 'That fact is already in memory.'))
    }
  })
}

function shortDate(date: string, intlLocale: string): string {
  const [year, month, day] = date.split('-').map(Number)
  return new Intl.DateTimeFormat(intlLocale, { month: 'short', day: 'numeric' }).format(
    new Date(year, month - 1, day)
  )
}

function factMeta(
  t: ReturnType<typeof useMobileTranslation>,
  intlLocale: string,
  fact: BotMemoryFact
) {
  const parts = [
    fact.date ? shortDate(fact.date, intlLocale) : null,
    fact.source
      ? t('bots.memory.source', 'From {{source}}', {
          source: botMemorySourceLink(fact.source).text
        })
      : null
  ].filter((part) => part !== null)
  return parts.length > 0 ? parts.join(' · ') : undefined
}

/** A fact reworded, as a page of its own: sheets can't open over the bot's drawer. */
export function MobileBotMemoryEditPage(props: {
  botId: string
  fact: BotMemoryFact
  draft: string
  onChange: (text: string) => void
  /** MEMORY.md as last read, to find the fact if the bot moved it meanwhile. */
  text: string
  disabled: boolean
  actions: MemoryActions
  onSaved: () => void
  onCancel: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { actions, botId, fact, draft } = props
  const save = async () => {
    // A fact the bot removed meanwhile is saved as a new one, as on the desktop.
    const now = findBotMemoryFact(props.text, fact)
    const saved = await saveBotMemory(actions, t, {
      botId,
      text: draft,
      ...(now ? { fact: now.text } : {})
    })
    if (saved) {
      props.onSaved()
    }
  }
  return (
    <>
      <SheetHeader
        title={t('bots.memory.title', 'Memory')}
        leading={{
          label: t('bots.memory.cancel', 'Cancel'),
          symbol: 'close',
          onPress: props.onCancel
        }}
        trailing={{
          label: t('bots.memory.save', 'Save'),
          symbol: 'check',
          onPress: () => void save(),
          disabled: props.disabled || draft.trim() === '',
          busy: actions.busy
        }}
      />
      <MessageBox
        accessibilityLabel={t('bots.memory.fact', 'Memory')}
        value={draft}
        onChangeText={props.onChange}
        autoFocus
        editable={!actions.busy}
        style={styles.field}
      />
    </>
  )
}

function TopicRow(props: {
  topic: BotMemoryTopic
  icon: ReactNode
  onOpen: ((path: string) => void) | null
}) {
  const t = useMobileTranslation()
  const { name, lines } = props.topic
  const path = `memory/${name}`
  const onOpen = props.onOpen
  return (
    <ListRow
      leading={props.icon}
      title={path}
      subtitle={
        lines === null
          ? undefined
          : t('bots.memory.topicLines', '{{count}} lines', {
              count: lines,
              defaultValue_one: '{{count}} line'
            })
      }
      navigates={onOpen !== null}
      onPress={onOpen ? () => onOpen(path) : undefined}
    />
  )
}

/** The topic files, then the archive, each opening in the file viewer. */
function TopicFiles(props: {
  topics: BotMemoryTopics
  onOpenFile: ((path: string) => void) | null
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { topics, archive } = props.topics
  const fileIcon = <FileText size={18} color={colors.textSecondary} strokeWidth={2} />
  const archiveIcon = <History size={18} color={colors.textSecondary} strokeWidth={2} />
  if (topics.length === 0 && !archive) {
    return null
  }
  return (
    <SettingsSection
      title={t('bots.memory.topicFiles', 'Topic files')}
      separatorInset={LIST_LEADING_INSET}
    >
      {topics.map((topic) => (
        <TopicRow key={topic.name} topic={topic} icon={fileIcon} onOpen={props.onOpenFile} />
      ))}
      {archive ? <TopicRow topic={archive} icon={archiveIcon} onOpen={props.onOpenFile} /> : null}
    </SettingsSection>
  )
}

function Facts(
  props: {
    botId: string
    text: string
    topics: BotMemoryTopics | null
    disabled: boolean
    actions: MemoryActions
    onEdit: (fact: BotMemoryFact) => void
    onOpenFile: ((path: string) => void) | null
  } & QuickAdd
) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { botId, actions, quickAdd, setQuickAdd } = props
  const facts = parseBotMemoryFacts(props.text)
  const lines = countBotMemoryLines(props.text)
  const locked = props.disabled || actions.busy
  const add = async () => {
    const submitted = quickAdd
    const text = submitted.trim()
    if (locked || !botMemoryFactHasWords(text)) {
      return
    }
    const saved = await saveBotMemory(actions, t, { botId, text })
    if (saved) {
      setQuickAdd((current) => (current === submitted ? '' : current))
    }
  }
  const forget = (fact: BotMemoryFact) =>
    void actions.run(async (client) => {
      botMemoryForget.interpret(
        await botMemoryForget.request(
          client,
          { botId, fact: botMemoryFactLine(props.text, fact) },
          { failWhenDisconnected: true }
        )
      )
    })
  return (
    <>
      <TextField
        leading={<Plus size={18} color={colors.textMuted} strokeWidth={2} />}
        trailing={
          botMemoryFactHasWords(quickAdd) ? (
            <MobileBotTextButton
              label={t('bots.memory.save', 'Save')}
              disabled={locked}
              onPress={() => void add()}
            />
          ) : undefined
        }
        accessibilityLabel={t('bots.memory.add', 'Add memory')}
        placeholder={t('bots.memory.addPlaceholder', 'Remember something new…')}
        value={quickAdd}
        onChangeText={setQuickAdd}
        returnKeyType="done"
        onSubmitEditing={() => void add()}
        style={styles.quickAdd}
      />
      <SectionHeader
        title={MEMORY_FILE}
        trailing={
          <View style={styles.gauge}>
            <Text style={styles.gaugeText}>
              {t('bots.memory.lines', '{{count}} / {{cap}} lines', {
                count: lines,
                cap: BOT_MEMORY_INDEX_LINE_CAP
              })}
            </Text>
            <View style={styles.gaugeTrack}>
              <View
                style={[
                  styles.gaugeFill,
                  { width: `${Math.min(100, (lines / BOT_MEMORY_INDEX_LINE_CAP) * 100)}%` }
                ]}
              />
            </View>
          </View>
        }
      />
      <ListGroup>
        {facts.length === 0 ? (
          <SettingsEmptyRow>{t('bots.memory.empty', 'No facts saved yet.')}</SettingsEmptyRow>
        ) : null}
        {facts.map((fact) => (
          <SwipeRowActions
            // A moved or changed fact remounts closed, so an open swipe never acts on another fact.
            key={`${fact.line}:${fact.date ?? ''}:${fact.text}`}
            enabled={!locked}
            trailing={[
              {
                label: t('bots.memory.edit', 'Edit'),
                accessibilityLabel: t('bots.memory.edit', 'Edit'),
                icon: Pencil,
                background: colors.textMuted,
                foreground: colors.onAccent,
                onPress: () => props.onEdit(fact)
              },
              {
                label: t('bots.memory.forget', 'Forget'),
                accessibilityLabel: t('bots.memory.forget', 'Forget'),
                icon: Trash2,
                background: colors.statusRed,
                foreground: colors.onStatusRed,
                onPress: () => forget(fact)
              }
            ]}
          >
            {(guardPress) => (
              <ListRow
                title={fact.text}
                wrapTitle
                subtitle={factMeta(t, intlLocale, fact)}
                disabled={props.disabled}
                busy={actions.busy}
                onPress={guardPress(() => props.onEdit(fact))}
              />
            )}
          </SwipeRowActions>
        ))}
      </ListGroup>
      {props.topics ? <TopicFiles topics={props.topics} onOpenFile={props.onOpenFile} /> : null}
    </>
  )
}

/** Quick add's text, kept by the page so it outlives a trip to edit a fact. */
type QuickAdd = { quickAdd: string; setQuickAdd: Dispatch<SetStateAction<string>> }

/** The Memory page, under its header, once MEMORY.md has been read. */
export function MobileBotMemoryBody(
  props: QuickAdd & {
    client: RpcClient | null
    botId: string
    text: string
    topics: BotMemoryTopics | null
    /** Offline: nothing can change. */
    disabled: boolean
    actions: MemoryActions
    onOpenFile: ((path: string) => void) | null
    onEdit: (fact: BotMemoryFact) => void
  }
) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const [tab, setTab] = useState<'facts' | 'history'>('facts')
  const facts = parseBotMemoryFacts(props.text)
  return (
    <>
      <MobileSegmentedControl
        segments={[
          {
            value: 'facts',
            label: t('bots.memory.tabFacts', 'What it knows'),
            trailing:
              facts.length > 0 ? <Text style={styles.count}>{` ${facts.length}`}</Text> : undefined
          },
          { value: 'history', label: t('bots.memory.tabHistory', 'History') }
        ]}
        selected={tab}
        onSelect={setTab}
        fill
        onSheet
        tabs
        style={styles.tabs}
      />
      {tab === 'facts' ? (
        <Facts {...props} />
      ) : (
        <MobileBotMemoryHistory
          client={props.client}
          botId={props.botId}
          version={props.text}
          disabled={props.disabled || props.actions.busy}
          actions={props.actions}
        />
      )}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  tabs: { marginTop: spacing.sm },
  count: { color: colors.textSecondary, fontWeight: '500' },
  quickAdd: { marginTop: spacing.md },
  field: { marginTop: spacing.sm },
  gauge: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  gaugeText: { fontSize: 13, color: colors.textSecondary, fontVariant: ['tabular-nums'] },
  gaugeTrack: {
    width: 40,
    height: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill,
    overflow: 'hidden'
  },
  gaugeFill: { height: '100%', borderRadius: radii.pill, backgroundColor: colors.textSecondary }
}))
