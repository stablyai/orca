// The right-hand bot chat follows the middle selection when that selection belongs to one chat.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { appStoreActions } from '@/store/actions'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useWorktreeGitCopyHostId } from '@/lib/workspace/ownership/worktree-git-copy'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Bot } from '#shared/bot-types'
import {
  botChatOwningSelection,
  botChatSelectionFromKey,
  botChatSelectionKey,
  botChatOwnerKey,
  type BotChatFollowCatalog,
  type BotChatOwner
} from '#shared/bots/chats/bot-chat-follows-selection'
import { findBotByWorkspace, useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useWorktreeBot } from '../workspaces/use-worktree-bot'
import { useBotOwnChatTree } from '../chat-tree/use-bot-chat-tree'

const SEP = '\u0000'

export type BotChatFollowValue = {
  /** The chat the middle selection belongs to. Null when it belongs to none. */
  owner: BotChatOwner | null
  /** The owning chat is not already a pane in the middle, so Chats can show it. */
  showsCompanion: boolean
  onBotHome: boolean
  /** Show the chat list instead of the owning chat until the middle selection changes. */
  showList: () => void
}

type OwnerHold = { key: string; owner: BotChatOwner | null }

// A named chat sticks for its selection, so a catalog refresh cannot move the panel mid-read.
function holdOwner(held: OwnerHold, key: string, owner: BotChatOwner | null): OwnerHold {
  return held.key === key && (held.owner !== null || owner === null) ? held : { key, owner }
}

const BotChatFollowContext = createContext<BotChatFollowValue | null>(null)

let revealedFollowToken: string | null = null

/** True the first time this follow token should open the Chats tab. A remount does not repeat it. */
export function claimBotChatFollowReveal(token: string | null): boolean {
  if (!token) {
    revealedFollowToken = null
    return false
  }
  if (token === revealedFollowToken) {
    return false
  }
  revealedFollowToken = token
  return true
}

function sessionShown(middleSessionKey: string, chatId: string, liveSessionId?: string): boolean {
  if (!middleSessionKey) {
    return false
  }
  const shown = middleSessionKey.split(SEP)
  return shown.includes(chatId) || (liveSessionId != null && shown.includes(liveSessionId))
}

export function BotChatFollowProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const botsOn = useBotsEnabled()
  const bots = useBots(botsOn)
  const selectionKey = useAppStoreFields(
    [
      'activeView',
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree',
      'activeWorkspaceExecutionHostId'
    ],
    (state) => {
      const tab = selectFrontTab(state)
      const key = state.activeWorkspaceKey ?? state.activeWorktreeId
      return botChatSelectionKey({
        // `worktree:` keys name the bare worktree id that workers and tab maps use.
        workspaceId: key ? normalizeWorkspaceSessionKeyToWorkspaceId(key) : null,
        contentType: tab?.contentType ?? null,
        entityId: tab?.entityId ?? null,
        tabId: tab?.id ?? null,
        paneKey: null,
        hostId: state.activeWorkspaceExecutionHostId ?? LOCAL_EXECUTION_HOST_ID
      })
    }
  )
  const middleSessionKey = useAppStoreFields(
    [
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeView',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    (state) => {
      const key = state.activeWorkspaceKey ?? state.activeWorktreeId
      if (!key || state.activeView !== 'terminal') {
        return ''
      }
      const workspaceId = normalizeWorkspaceSessionKeyToWorkspaceId(key)
      const groups = state.groupsByWorktree[workspaceId]
      const tabs = state.unifiedTabsByWorktree[workspaceId]
      if (!groups || !tabs) {
        return ''
      }
      const ids: string[] = []
      for (const group of groups) {
        if (!group.activeTabId) {
          continue
        }
        const tab = tabs.find((item) => item.id === group.activeTabId)
        if (tab?.contentType === 'agent-session' && tab.entityId) {
          ids.push(tab.entityId)
        }
      }
      return ids.join(SEP)
    }
  )
  const selection = botChatSelectionFromKey(selectionKey)
  const workspaceId = selection.workspaceId ? physicalWorkspaceOf(selection.workspaceId) : null
  // A `person:` selection's physical id is its Home folder, which the copy lookup does not tie to the
  // selected host, so the selection's own host comes first.
  const selectedHost = useAppStoreKey('activeWorkspaceExecutionHostId')
  const copyHostId = useWorktreeGitCopyHostId(workspaceId)
  const hostId = parseRoutableExecutionHostId(selectedHost)?.id ?? copyHostId ?? undefined
  // A dispatched top-level worker has no Home folder above it, only its durable owner stamp.
  const botOwner = useAppStoreFields(
    ['repos', 'worktreesByRepo', 'activeWorktreeId', 'activeWorkspaceExecutionHostId'],
    (state) => (workspaceId ? findWorktreeById(state, workspaceId, hostId)?.botOwner : undefined)
  )
  const folderBot = useWorktreeBot(
    { id: workspaceId ?? '', hostId, botOwner },
    botsOn && workspaceId !== null
  )
  const workspaceBot =
    botsOn && workspaceId ? (findBotByWorkspace(bots, workspaceId, hostId) ?? folderBot) : null
  const workspaceTree = useBotOwnChatTree(workspaceBot)
  const ready =
    workspaceBot === null || workspaceTree.state === 'ready' || workspaceTree.state === 'failed'
  const catalogs = useMemo(
    (): BotChatFollowCatalog[] =>
      workspaceBot
        ? [
            {
              hostId: workspaceBot.hostId,
              botId: workspaceBot.id,
              homeChatId: workspaceBot.chatSessionId,
              chats: workspaceTree.chats,
              workspaceChats: workspaceTree.workspaceChats,
              workspaceChatsByHost: workspaceTree.workspaceChatsByHost
            }
          ]
        : [],
    [workspaceBot, workspaceTree]
  )
  const resolved =
    botsOn && ready ? botChatOwningSelection({ ...selection, workspaceId }, catalogs) : null
  const [held, setHeld] = useState<OwnerHold>({ key: '', owner: null })
  const next = holdOwner(held, selectionKey, resolved)
  if (next !== held) {
    setHeld(next)
  }
  // Turning bots off drops the owner at once, since a held one would otherwise stick.
  const owner = botsOn ? next.owner : null
  const ownerBot = useMemo(
    () =>
      owner
        ? (bots.find((bot) => bot.id === owner.botId && bot.hostId === owner.hostId) ?? null)
        : null,
    [bots, owner]
  )
  const ownerTree = useBotOwnChatTree(ownerBot)
  const ownerRow = owner ? ownerTree.chats.find((chat) => chat.chatId === owner.chatId) : undefined
  const shownInMiddle = owner
    ? sessionShown(middleSessionKey, owner.chatId, ownerRow?.liveSessionId)
    : false
  const onBotHome = useBotForWorkspace(workspaceId, hostId) !== null
  const [listFor, setListFor] = useState<string | null>(null)
  // Another selection ends the list override, so coming back follows again.
  if (listFor !== null && listFor !== selectionKey) {
    setListFor(null)
  }
  const showList = useCallback(() => setListFor(selectionKey), [selectionKey])
  const showsCompanion = owner !== null && !shownInMiddle && listFor !== selectionKey
  const value = useMemo(
    (): BotChatFollowValue => ({ owner, showsCompanion, onBotHome, showList }),
    [owner, showsCompanion, onBotHome, showList]
  )
  return <BotChatFollowContext value={value}>{children}</BotChatFollowContext>
}

/** Selects the existing Chats tab once per owned chat, and again when that chat leaves the middle. */
export function useBotChatFollowTab(): void {
  const follow = useBotChatFollow()
  const owner = follow.owner
  const claimKey = owner
    ? `${botChatOwnerKey(owner)}\u0000${follow.showsCompanion ? 'companion' : 'list'}`
    : null
  useEffect(() => {
    if (!claimBotChatFollowReveal(claimKey)) {
      return
    }
    // Not a user pick, so a pending shared-agent open keeps waiting.
    appStoreActions.setRightSidebarTab('bot-chats')
  }, [claimKey])
}

/** The bot the middle selection belongs to, or null outside the sidebar and when it belongs to none. */
export function useOwnedBot(): Bot | null {
  const follow = useContext(BotChatFollowContext)
  const owner = follow?.owner ?? null
  const bots = useBots(owner !== null)
  if (!owner) {
    return null
  }
  return bots.find((bot) => bot.id === owner.botId && bot.hostId === owner.hostId) ?? null
}

export function useBotChatFollow(): BotChatFollowValue {
  const value = useContext(BotChatFollowContext)
  if (!value) {
    throw new Error('missing-bot-chat-follow-provider')
  }
  return value
}
