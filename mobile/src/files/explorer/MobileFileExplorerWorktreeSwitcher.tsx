import { useMemo, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { FolderGit2 } from 'lucide-react-native'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import type { NavBarScrollProps } from '../../components/nav-bar/NavBar'
import { PickerModal } from '../../components/sheets/PickerModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { BotChatTreeChat } from '../../../../src/shared/bots/bot-chat-tree'
import { useWorkspaceClient } from '../../worktree/execution-hosts/use-workspace-client'
import { MobileFileExplorerPanel } from './MobileFileExplorerPanel'
import {
  collectBotExplorerWorktrees,
  resolveSelectedWorktree,
  WORKTREE_SEARCH_FROM,
  type MobileExplorerWorktree
} from './mobile-file-explorer-worktrees'
import { setBotExplorerWorktree, useBotExplorerWorktree } from './explorer-worktree-store'
import { useLiveExplorerWorktrees } from './use-live-explorer-worktrees'
import { useExplorerFinishedWorkers } from './use-explorer-finished-workers'

function worktreeLabel(worktree: MobileExplorerWorktree, t: Translate): string {
  if (worktree.home) {
    return t('files.fileExplorerPanel.worktreeHome', 'Home')
  }
  return worktree.name.length > 0 ? worktree.name : worktree.worktreeId
}

/** The row's second line names where the workspace lives; a chat work's branch when the host hasn't. */
function worktreeSubtitle(worktree: MobileExplorerWorktree, t: Translate): string | undefined {
  if (worktree.unreachable) {
    return t('files.fileExplorerPanel.worktreeUnreachable', 'Not reachable')
  }
  if (worktree.home) {
    return undefined
  }
  return worktree.path ?? worktree.branch
}

function WorktreeIcon() {
  const colors = useMobileColors()
  return <FolderGit2 size={17} color={colors.textSecondary} strokeWidth={2.2} />
}

/** The Files tab's root row: which worktree the browser is rooted at; tapping opens the pick sheet. */
export function MobileFileExplorerWorktreeRow({
  worktree,
  onPress
}: {
  worktree: MobileExplorerWorktree
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const label = worktreeLabel(worktree, t)
  const subtitle = worktreeSubtitle(worktree, t)
  return (
    <ListRow
      title={label}
      subtitle={subtitle}
      leading={<WorktreeIcon />}
      emphasis="content"
      picker
      accessibilityLabel={t(
        'files.fileExplorerPanel.worktreePicker',
        'Workspace: {{name}}. Opens the workspace list.',
        { name: label }
      )}
      onPress={onPress}
    />
  )
}

/** The pick sheet: every worktree this bot offers, the current one checked, unreachable ones dimmed. */
export function MobileFileExplorerWorktreeSheet({
  worktrees,
  selectedWorktreeId,
  onPick,
  onClose
}: {
  worktrees: readonly MobileExplorerWorktree[]
  selectedWorktreeId: string
  onPick: (worktree: MobileExplorerWorktree) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const options = worktrees.map((worktree) => ({
    value: worktree.id,
    label: worktreeLabel(worktree, t),
    // A workspace the host cannot say about says so, rather than why it is dimmed.
    subtitle: worktree.unreachable
      ? t('files.fileExplorerPanel.worktreeUnreachable', 'Not reachable')
      : (worktreeSubtitle(worktree, t) ?? undefined),
    disabled: worktree.unreachable
  }))
  return (
    <PickerModal
      visible
      title={t('files.fileExplorerPanel.pickWorktree', 'Select workspace')}
      options={options}
      selected={selectedWorktreeId}
      onSelect={(id) => {
        const picked = worktrees.find((worktree) => worktree.id === id)
        if (picked) {
          onPick(picked)
        }
      }}
      onClose={onClose}
      searchable={worktrees.length >= WORKTREE_SEARCH_FROM}
    />
  )
}

/** The bot panel's Files tab: the worktree switcher over the explorer, remembering the last pick. */
export function MobileBotFileExplorer(props: {
  hostId: string
  botId: string
  /** The session's worktree handle, the explorer's root until the owner switches. */
  sessionWorktreeId: string
  /** The bot's folder workspace id, bare or `folder:`-prefixed; the list's "Home". */
  folderWorkspaceId?: string
  /** The bot's chats, whose workers ran in the other worktrees offered. */
  chats: readonly BotChatTreeChat[]
  /** The explorer's own title, as before the switcher. */
  name?: string
  /** This tab always renders embedded and headerless; accepted so the panel's caller reads the same. */
  embedded?: boolean
  headerless?: boolean
  /** Drives the enclosing panel's scroll hairline while embedded headerless. */
  scrollProps?: NavBarScrollProps
}): ReactNode {
  const styles = useThemedStyles(stylesSheet)
  const remembered = useBotExplorerWorktree(props.hostId, props.botId)
  const { client, state: connState } = useWorkspaceClient(props.hostId)
  const live = useLiveExplorerWorktrees(client, connState)
  // The chat tree caps each chat's shown finished workers; the extra pages carry the rest of the
  // workspaces this tab must offer.
  const extraFinished = useExplorerFinishedWorkers(client, connState, props.botId, props.chats)
  const chats = useMemo(
    () =>
      extraFinished.size === 0
        ? props.chats
        : props.chats.map((chat) => {
            const more = extraFinished.get(chat.chatId)
            return more && more.length > 0
              ? { ...chat, finished: [...chat.finished, ...more] }
              : chat
          }),
    [props.chats, extraFinished]
  )
  const worktrees = useMemo(
    () =>
      collectBotExplorerWorktrees({
        chats,
        folderWorkspaceId: props.folderWorkspaceId,
        fallbackWorktreeId: props.sessionWorktreeId,
        live: live ?? undefined
      }),
    [chats, props.folderWorkspaceId, props.sessionWorktreeId, live]
  )
  // A pick the list no longer holds falls back to the session's own worktree.
  const selected = resolveSelectedWorktree(remembered, worktrees, props.sessionWorktreeId)
  const current = worktrees.find((wt) => wt.worktreeId === selected)
  const [picking, setPicking] = useState(false)
  return (
    <View style={styles.host}>
      {worktrees.length > 1 && current ? (
        <View style={styles.switcher}>
          <ListGroup>
            <MobileFileExplorerWorktreeRow worktree={current} onPress={() => setPicking(true)} />
          </ListGroup>
        </View>
      ) : null}
      {/* A new worktree remounts the explorer: its tree, scroll and expansion start over. */}
      <MobileFileExplorerPanel
        key={selected}
        hostId={props.hostId}
        worktreeId={selected}
        name={props.name}
        embedded
        headerless
        scrollProps={props.scrollProps}
      />
      {picking ? (
        <MobileFileExplorerWorktreeSheet
          worktrees={worktrees}
          selectedWorktreeId={current?.id ?? ''}
          onPick={(worktree) => setBotExplorerWorktree(props.hostId, props.botId, worktree.id)}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  host: { flex: 1 },
  switcher: { paddingHorizontal: spacing.sm, paddingTop: spacing.xs }
}))
