// Settings › Memory: the desktop's BotMemoryPanel. What it knows lists MEMORY.md's facts with Quick add,
// Edit and Forget (swipe left, or tap to edit); History lists every change with Undo.
import { useState, type Dispatch, type SetStateAction } from 'react'
import { FileText, History, Pencil, Plus, Trash2 } from 'lucide-react-native'
import {
  BOT_MEMORY_INDEX_LINE_CAP,
  type BotMemoryFact,
  botMemorySourceLink,
  countBotMemoryLines,
  findBotMemoryFact,
  parseBotMemoryFacts
} from '../../../../src/shared/bot-memory-lines'
import { botMemoryFactHasWords } from '../../../../src/shared/bot-memory-quick-add'
import { TextField } from '../../components/composer-input/TextField'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { ListGroup, ListRow as SettingsListRow } from '../../components/list/ListGroup'
import { SwipeRowActions } from '../../components/list/SwipeRowActions'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { SettingsEmptyRow } from '../../settings/settings-screen-frame'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Text } from '../../ui/components/Text'
import { TextArea } from '../../ui/components/TextField'
import { Icon, type UiIcon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileBotTextButton } from '../MobileBotTextButton'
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
  /** MEMORY.md as last read, to find the fact if the bot moved it meanwhile. */
  text: string
  disabled: boolean
  actions: MemoryActions
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const { actions, botId, fact } = props
  const [draft, setDraft] = useState(fact.text)
  const save = async () => {
    // A fact the bot removed meanwhile is saved as a new one, as on the desktop.
    const now = findBotMemoryFact(props.text, fact)
    const saved = await saveBotMemory(actions, t, {
      botId,
      text: draft,
      ...(now ? { fact: now.text } : {})
    })
    if (saved) {
      props.onClose()
    }
  }
  return (
    <>
      <SheetHeader
        title={t('bots.memory.title', 'Memory')}
        leading={{ label: t('bots.memory.cancel', 'Cancel'), onPress: props.onClose }}
        trailing={{
          label: t('bots.memory.save', 'Save'),
          onPress: () => void save(),
          disabled: props.disabled || draft.trim() === '',
          busy: actions.busy
        }}
      />
      <TextArea
        className="pt-4"
        label={t('bots.memory.fact', 'Memory')}
        value={draft}
        onChangeText={setDraft}
        autoFocus
        disabled={actions.busy}
      />
    </>
  )
}

function TopicRow(props: {
  topic: BotMemoryTopic
  icon: UiIcon
  onOpen: ((path: string) => void) | null
}) {
  const t = useMobileTranslation()
  const { name, lines } = props.topic
  const path = `memory/${name}`
  const onOpen = props.onOpen
  return (
    <ListRow
      leading={{ kind: 'icon', icon: props.icon }}
      title={path}
      subtitle={
        lines === null
          ? undefined
          : t('bots.memory.topicLines', '{{count}} lines', {
              count: lines,
              defaultValue_one: '{{count}} line'
            })
      }
      subtitleLines={2}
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
  const t = useMobileTranslation()
  const { topics, archive } = props.topics
  if (topics.length === 0 && !archive) {
    return null
  }
  return (
    <ListSection className="-mx-4" header={t('bots.memory.topicFiles', 'Topic files')}>
      {topics.map((topic) => (
        <TopicRow key={topic.name} topic={topic} icon={FileText} onOpen={props.onOpenFile} />
      ))}
      {archive ? (
        <TopicRow key="archive" topic={archive} icon={History} onOpen={props.onOpenFile} />
      ) : null}
    </ListSection>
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
  const colors = useUiColors()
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
          { botId, fact: fact.text },
          { failWhenDisconnected: true }
        )
      )
    })
  return (
    <>
      <View className="mt-3">
        <TextField
          leading={<Icon icon={Plus} size={20} color={colors.mutedForeground} />}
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
          editable={!props.disabled}
          returnKeyType="done"
          onSubmitEditing={() => void add()}
        />
      </View>
      <View className="flex-row items-center gap-2 px-4 pt-6 pb-2">
        <Text
          variant="footnote"
          tone="muted"
          accessibilityRole="header"
          numberOfLines={1}
          className="shrink"
        >
          {MEMORY_FILE}
        </Text>
        <View className="flex-1" />
        <Text variant="footnote" tone="muted" className="tabular-nums">
          {t('bots.memory.lines', '{{count}} / {{cap}} lines', {
            count: lines,
            cap: BOT_MEMORY_INDEX_LINE_CAP
          })}
        </Text>
        <View className="h-1 w-10 overflow-hidden rounded-full bg-fill">
          <View
            className="h-full rounded-full bg-muted-foreground"
            style={{ width: `${Math.min(100, (lines / BOT_MEMORY_INDEX_LINE_CAP) * 100)}%` }}
          />
        </View>
      </View>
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
                background: colors.mutedForeground,
                foreground: colors.brandForeground,
                onPress: () => props.onEdit(fact)
              },
              {
                label: t('bots.memory.forget', 'Forget'),
                accessibilityLabel: t('bots.memory.forget', 'Forget'),
                icon: Trash2,
                background: colors.danger,
                foreground: colors.brandForeground,
                onPress: () => forget(fact)
              }
            ]}
          >
            {(guardPress) => (
              <SettingsListRow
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
  const t = useMobileTranslation()
  const [tab, setTab] = useState<'facts' | 'history'>('facts')
  const facts = parseBotMemoryFacts(props.text)
  return (
    <>
      <View className="mt-2">
        <MobileSegmentedControl
          segments={[
            {
              value: 'facts',
              label: t('bots.memory.tabFacts', 'What it knows'),
              trailing:
                facts.length > 0 ? (
                  <Text variant="footnote" tone="muted" weight="medium">{` ${facts.length}`}</Text>
                ) : undefined
            },
            { value: 'history', label: t('bots.memory.tabHistory', 'History') }
          ]}
          selected={tab}
          onSelect={setTab}
          fill
          onSheet
          tabs
        />
      </View>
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
