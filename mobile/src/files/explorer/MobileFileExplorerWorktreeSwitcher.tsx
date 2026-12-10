import { useMemo, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { FolderGit2 } from 'lucide-react-native'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { PickerModal } from '../../components/sheets/PickerModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { BotChatTreeChat } from '../../../../src/shared/bots/bot-chat-tree'
import { MobileFileExplorerPanel } from './MobileFileExplorerPanel'
import {
  collectBotExplorerWorktrees,
  type MobileExplorerWorktree
} from './mobile-file-explorer-worktrees'
import { setBotExplorerWorktree, useBotExplorerWorktree } from './explorer-worktree-store'

/** Below this many worktrees the pick sheet shows no search field. */
const SEARCH_FROM = 6

function worktreeLabel(worktree: MobileExplorerWorktree, t: Translate): string {
  return worktree.home ? t('files.fileExplorerPanel.worktreeHome', 'Home') : worktree.name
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
  return (
    <ListRow
      title={label}
      subtitle={worktree.branch}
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
  onPick: (worktreeId: string) => void
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const options = worktrees.map((worktree) => ({
    value: worktree.worktreeId,
    label: worktreeLabel(worktree, t),
    subtitle: worktree.branch,
    disabled: worktree.unreachable
  }))
  return (
    <PickerModal
      visible
      title={t('files.fileExplorerPanel.pickWorktree', 'Select workspace')}
      options={options}
      selected={selectedWorktreeId}
      onSelect={onPick}
      onClose={onClose}
      searchable={worktrees.length >= SEARCH_FROM}
    />
  )
}

/** The bot panel's Files tab: the worktree switcher over the explorer, remembering the last pick. */
export function MobileBotFileExplorer(props: {
  hostId: string
  /** The phone's key for the bot's host, under which the remembered pick lives. */
  hostKey: string
  botId: string
  /** The session's worktree handle, the explorer's root until the owner switches. */
  sessionWorktreeId: string
  /** The bot's folder workspace id, bare or `folder:`-prefixed; the list's "Home". */
  folderWorkspaceId?: string
  /** The bot's chats, whose workers ran in the other worktrees offered. */
  chats: readonly BotChatTreeChat[]
  /** The explorer's own title, as before the switcher. */
  name?: string
}): ReactNode {
  const styles = useThemedStyles(stylesSheet)
  const remembered = useBotExplorerWorktree(props.hostKey, props.botId)
  const worktrees = useMemo(
    () =>
      collectBotExplorerWorktrees({
        chats: props.chats,
        folderWorkspaceId: props.folderWorkspaceId,
        fallbackWorktreeId: props.sessionWorktreeId
      }),
    [props.chats, props.folderWorkspaceId, props.sessionWorktreeId]
  )
  // A pick the list no longer holds falls back to the session's own worktree.
  const selected =
    remembered !== undefined && worktrees.some((wt) => wt.worktreeId === remembered)
      ? remembered
      : props.sessionWorktreeId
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
      />
      {picking ? (
        <MobileFileExplorerWorktreeSheet
          worktrees={worktrees}
          selectedWorktreeId={selected}
          onPick={(worktreeId) => setBotExplorerWorktree(props.hostKey, props.botId, worktreeId)}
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
