// Settings › Soul and Settings › Memory: SOUL.md read as the desktop's Read view shows it, and MEMORY.md
// as the desktop's Memory panel.
import { useState, type ReactNode } from 'react'
import { MessageSquareText } from 'lucide-react-native'
import type { BotMemoryFact } from '../../../../src/shared/bot-memory-lines'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { MobileMarkdown } from '../../components/markdown/MobileMarkdown'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { isHostNotConnectedError } from '../../query/host-query-errors'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileBotMemoryBody, MobileBotMemoryEditPage, type MemoryActions } from './MobileBotMemory'
import { useBotHomeFile, useBotMemoryTopics, type BotHomeFileRead } from './use-bot-home-files'

// File names, never translated.
const SOUL_FILE = 'SOUL.md'
const MEMORY_FILE = 'MEMORY.md'

/** What the Soul and Memory pages read and change: the bot's home on its host. */
export type SoulAndMemoryPageProps = {
  client: RpcClient | null
  bot: { id: string; folderWorkspaceId: string }
  /** The route's read count: the files read again with it. */
  reads: number
  showToast: (message: string, durationMs?: number) => void
  online: boolean
  hostName: string
  banner: ReactNode
  onBack: () => void
}

/** A home file's loading, offline and error states; its text once read. */
function HomeFileBody(props: {
  read: BotHomeFileRead
  name: string
  /** The page's name, "Soul" or "Memory", for the failed read's title. */
  title: string
  hostName: string
  onRetry: () => void
  children: (text: string) => ReactNode
}) {
  const t = useMobileTranslation()
  const { read, name } = props
  if (read.status === 'ready') {
    return props.children(read.text)
  }
  if (read.status === 'offline') {
    return (
      <SettingsNote>
        {t('bots.homeFile.offline', '{{file}} opens once {{host}} is back.', {
          file: name,
          host: props.hostName
        })}
      </SettingsNote>
    )
  }
  if (read.status === 'failed') {
    return (
      <MobileStateView
        title={t('bots.homeFile.readFailed', 'Couldn’t read {{name}}', { name: props.title })}
        details={read.error || null}
        action={{ label: t('bots.homeFile.retry', 'Retry'), onPress: props.onRetry }}
      />
    )
  }
  return (
    <View className="pt-4">
      <Spinner label={t('bots.homeFile.reading', 'Reading {{file}}…', { file: name })} />
    </View>
  )
}

/** SOUL.md as the desktop's Read view shows it; phones can't write files, so Change in chat asks the bot. */
export function MobileBotSoulPage(
  props: SoulAndMemoryPageProps & { onAskInChat: ((draft: string) => void) | null }
) {
  const t = useMobileTranslation()
  const soul = useBotHomeFile(props.client, props.bot.folderWorkspaceId, SOUL_FILE, props.reads)
  const onAskInChat = props.onAskInChat
  return (
    <>
      <SheetHeader
        title={t('bots.soul.title', 'Soul')}
        onBack={{ label: t('bots.lookAround.back', 'Back to Settings'), onPress: props.onBack }}
      />
      {props.banner}
      <HomeFileBody
        read={soul.read}
        name={SOUL_FILE}
        title={t('bots.soul.title', 'Soul')}
        hostName={props.hostName}
        onRetry={soul.refresh}
      >
        {(text) => {
          const lines = text ? text.split('\n').length : 0
          const words = text.trim() ? text.trim().split(/\s+/).length : 0
          return (
            <>
              <View className="flex-row items-center gap-2 px-4 pt-6 pb-2">
                <Text
                  variant="footnote"
                  tone="muted"
                  accessibilityRole="header"
                  numberOfLines={1}
                  className="shrink"
                >
                  {SOUL_FILE}
                </Text>
                <View className="flex-1" />
                <Text variant="footnote" tone="muted" numberOfLines={1} className="shrink">
                  {t('bots.soul.stats', '{{lines}} lines · {{words}} words', {
                    lines,
                    words
                  })}
                </Text>
              </View>
              <View className="overflow-hidden rounded-lg bg-card px-4 py-3">
                {text.trim() ? (
                  <MobileMarkdown content={text} />
                ) : (
                  <Text variant="subhead" tone="muted">
                    {t('bots.soul.empty', 'No instructions yet.')}
                  </Text>
                )}
              </View>
              {onAskInChat ? (
                <ListSection className="-mx-4">
                  <ListRow
                    leading={{ kind: 'icon', icon: MessageSquareText }}
                    title={t('bots.soul.changeInChat', 'Change in chat')}
                    onPress={() =>
                      onAskInChat(t('bots.soul.changeDraft', 'Change your SOUL.md so that '))
                    }
                  />
                </ListSection>
              ) : null}
            </>
          )
        }}
      </HomeFileBody>
    </>
  )
}

/** The desktop's Memory panel: What it knows and History. */
export function MobileBotMemoryPage(
  props: SoulAndMemoryPageProps & {
    /** memory/'s files as Settings listed them. */
    topicNames: readonly string[] | null
    /** Opens a file in the bot's folder in the file viewer; null where there is none. */
    onOpenFile: ((path: string) => void) | null
  }
) {
  const t = useMobileTranslation()
  const { client, bot } = props
  const memory = useBotHomeFile(client, bot.folderWorkspaceId, MEMORY_FILE, props.reads)
  const topics = useBotMemoryTopics(client, bot.folderWorkspaceId, props.topicNames)
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<BotMemoryFact | null>(null)
  const [quickAdd, setQuickAdd] = useState('')
  // Settings' own Back closes the page; this one closes the open fact first.
  useBackClaim(
    editing
      ? () => {
          setEditing(null)
          return true
        }
      : null
  )
  const actions: MemoryActions = {
    busy,
    showToast: (message) => props.showToast(message, 2400),
    run: async (change) => {
      if (!client) {
        return false
      }
      setBusy(true)
      try {
        await change(client)
        return true
      } catch (error) {
        props.showToast(
          isHostNotConnectedError(error)
            ? t('bots.items.write.offline', '{{host}} is offline.', { host: props.hostName })
            : error instanceof Error && error.message
              ? error.message
              : t('bots.errors.generic', 'Something went wrong. Try again.'),
          1800
        )
        return false
      } finally {
        setBusy(false)
        memory.refresh()
      }
    }
  }
  const disabled = !props.online
  if (editing && memory.read.status === 'ready') {
    return (
      <MobileBotMemoryEditPage
        botId={bot.id}
        fact={editing}
        text={memory.read.text}
        disabled={disabled}
        actions={actions}
        onClose={() => setEditing(null)}
      />
    )
  }
  return (
    <>
      <SheetHeader
        title={t('bots.memory.title', 'Memory')}
        onBack={{ label: t('bots.lookAround.back', 'Back to Settings'), onPress: props.onBack }}
      />
      {props.banner}
      <HomeFileBody
        read={memory.read}
        name={MEMORY_FILE}
        title={t('bots.memory.title', 'Memory')}
        hostName={props.hostName}
        onRetry={memory.refresh}
      >
        {(text) => (
          <MobileBotMemoryBody
            client={client}
            botId={bot.id}
            text={text}
            topics={topics}
            disabled={disabled}
            actions={actions}
            onOpenFile={props.onOpenFile}
            onEdit={setEditing}
            quickAdd={quickAdd}
            setQuickAdd={setQuickAdd}
          />
        )}
      </HomeFileBody>
    </>
  )
}
