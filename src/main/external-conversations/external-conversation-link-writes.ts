import { externalConversationTitle } from '../../shared/external-conversation-title'
import type {
  ExternalConversationLink,
  SlackPlace
} from '../../shared/connectors/external-conversation-link'
import {
  isValidSlackPlace,
  parseSlackPlace,
  slackPlaceOfConversation
} from '../../shared/connectors/slack-mirror-state'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { isLocalChatAppSource } from '#shared/connectors/chat-app-registry'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { AgentPaneWorkspace } from '../agent-hooks/observations/agent-transition-detector'
import { chatLink, type LinkableChat } from './external-conversation-chat-delivery'
import {
  allLinks,
  findEarlierLink,
  findLink,
  findLinkForPane,
  linksOf,
  readLinks,
  removeLink,
  sameConversation,
  writeLink,
  type ExternalConversationLinkStore,
  type LinkedConversation
} from './external-conversation-links'
import type { ConversationKey } from './external-conversation-types'

function sameSlackPlace(a: SlackPlace | undefined, b: SlackPlace | undefined): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.teamId === b.teamId &&
      a.channelId === b.channelId &&
      a.threadTs === b.threadTs)
  )
}

/** Keeps a fact on the conversation's link; false when it is gone or already says so. A known
 *  workspace is read alone, never the whole inventory. */
export function writeLinkFact(
  store: ExternalConversationLinkStore,
  key: ConversationKey,
  fact:
    | Pick<ExternalConversationLink, 'agent' | 'agentSwitchFence' | 'pendingAgentSwitch'>
    | Pick<ExternalConversationLink, 'pendingAgentSwitch'>
    | Pick<ExternalConversationLink, 'place'>
    | Pick<ExternalConversationLink, 'slackPlace'>
    | Pick<ExternalConversationLink, 'lastTurn'>
    | Pick<ExternalConversationLink, 'adoptedTurn'>
    | Pick<ExternalConversationLink, 'muted' | 'leaveLine'>
    | Pick<ExternalConversationLink, 'leaveLine'>
    | Pick<ExternalConversationLink, 'startsOver'>,
  workspace?: AgentPaneWorkspace
): boolean {
  const kept = workspace && readLinks(store, workspace).find((link) => sameConversation(link, key))
  const linked = workspace ? (kept ? { workspace, link: kept } : null) : findLink(store, key)
  if (!linked) {
    return false
  }
  if (
    'slackPlace' in fact &&
    (!fact.slackPlace ||
      !isValidSlackPlace(fact.slackPlace) ||
      linked.link.source !== 'slack' ||
      parseSlackPlace(linked.link.externalId) !== null ||
      linked.link.slackPlace !== undefined)
  ) {
    return false
  }
  const base =
    'slackPlace' in fact ? (({ slackPlaceChecked: _c, ...rest }) => rest)(linked.link) : linked.link
  const next = { ...base, ...fact }
  if (
    next.agent === linked.link.agent &&
    next.agentSwitchFence === linked.link.agentSwitchFence &&
    next.pendingAgentSwitch?.agent === linked.link.pendingAgentSwitch?.agent &&
    next.pendingAgentSwitch?.baseFence === linked.link.pendingAgentSwitch?.baseFence &&
    next.place === linked.link.place &&
    sameSlackPlace(next.slackPlace, linked.link.slackPlace) &&
    next.lastTurn === linked.link.lastTurn &&
    next.adoptedTurn === linked.link.adoptedTurn &&
    next.muted === linked.link.muted &&
    next.leaveLine === linked.link.leaveLine &&
    next.startsOver === linked.link.startsOver
  ) {
    return false
  }
  if (next.agentSwitchFence === undefined) {
    delete next.agentSwitchFence
  }
  if (next.pendingAgentSwitch === undefined) {
    delete next.pendingAgentSwitch
  }
  if (next.adoptedTurn === undefined) {
    delete next.adoptedTurn
  }
  if (next.muted === undefined) {
    delete next.muted
  }
  if (next.leaveLine === undefined) {
    delete next.leaveLine
  }
  writeLink(store, linked.workspace, next)
  return true
}

/** Resolved Slack coordinates for a linked conversation (persisted `slackPlace` or parsed `externalId`). */
export function readSlackPlace(
  store: ExternalConversationLinkStore,
  key: ConversationKey
): SlackPlace | null {
  return key.source === 'slack' ? slackPlaceOfConversation(findLink(store, key)?.link ?? key) : null
}

/** Records validated `slackPlace` once on an existing opaque Slack link and notifies listeners. */
export function noteOpaqueSlackPlace(
  deps: { store: ExternalConversationLinkStore; onLinked: () => void },
  key: ConversationKey,
  place: SlackPlace | null
): boolean {
  if (!place) {
    return false
  }
  try {
    if (!writeLinkFact(deps.store, key, { slackPlace: place })) {
      return false
    }
  } catch (error) {
    console.warn('[connectors] could not persist Slack coordinates on link', error)
    return false
  }
  if (!findLink(deps.store, key)?.link.slackPlace) {
    return false
  }
  deps.onLinked()
  return true
}

/** A bot thread's bot and whether someone muted it there; `not_bot` for another chat's link, null
 *  when it has none here. */
export function readThreadMute(
  store: ExternalConversationLinkStore,
  key: ConversationKey
):
  | {
      botId: string
      muted: boolean
      leaveLine?: number
      slackPlace?: SlackPlace
      teamsChannel?: true
    }
  | 'not_bot'
  | null {
  const link = findLink(store, key)?.link
  if (!link) {
    return null
  }
  return link.bot?.kind === 'bot'
    ? {
        botId: link.bot.botId,
        muted: link.muted === true,
        ...(link.leaveLine !== undefined ? { leaveLine: link.leaveLine } : {}),
        ...(link.slackPlace ? { slackPlace: link.slackPlace } : {}),
        ...(link.teamsChannel ? { teamsChannel: true as const } : {})
      }
    : 'not_bot'
}

/** Marks a bot thread seen at its chat's first open, wherever it is opened; false when no unseen
 *  thread runs in that chat. Bot threads live in bot homes, which are folder workspaces. */
export function markThreadSeen(
  store: ExternalConversationLinkStore,
  sessionId: string,
  at = Date.now()
): boolean {
  for (const folder of store.getFolderWorkspaces?.() ?? []) {
    const link = linksOf(folder.externalConversations).find(
      (entry) => entry.sessionId === sessionId && entry.seenAt === null
    )
    if (link) {
      writeLink(
        store,
        { worktreeId: folderWorkspaceKey(folder.id), sshHostId: null },
        {
          ...link,
          seenAt: at
        }
      )
      return true
    }
  }
  return false
}

/** Cloud chats an older Orca linked, kept as the first account's that watches. */
export function claimLinks(store: ExternalConversationLinkStore, account: string): void {
  for (const linked of allLinks(store)) {
    if (linked.link.account === undefined && !isLocalChatAppSource(linked.link.source)) {
      labelLink(store, linked, account)
    }
  }
}

/** Puts a cloud chat under the account whose cloud now brings its messages. */
export function labelLink(
  store: ExternalConversationLinkStore,
  { workspace, link }: LinkedConversation,
  account: string
): void {
  try {
    writeLink(store, workspace, { ...link, account })
  } catch (error) {
    // Left without one, no cloud hears of it; the other chats go on.
    console.warn("[connectors] could not save a chat's account", error)
  }
}

/** A chat `!new` replaced that closed after quiet days, owing nothing, has nothing left to say in the conversation. */
export function forgetEarlierChat(store: ExternalConversationLinkStore, sessionId: string): void {
  const { workspace, link } = findEarlierLink(store, chatPaneKey(sessionId)) ?? {}
  const current = link && findLink(store, link)?.link
  if (workspace && current) {
    const earlierChats = current.earlierChats?.filter((id) => id !== link.sessionId)
    writeLink(store, workspace, { ...current, earlierChats })
  }
}

/** The chats `!new` took the conversation from, the one it takes it from now included. */
function earlierChatsOf(kept: ExternalConversationLink | undefined) {
  const before = kept?.earlierChats ?? []
  const now = kept?.bot?.kind === 'bot' && kept.startsOver ? [...before, kept.sessionId] : before
  return now.length > 0 ? { earlierChats: now } : {}
}

/** A chat link, unless this exact one exists; a conversation names one place and a chat has one conversation. */
export function writeChatLink(
  store: ExternalConversationLinkStore,
  key: ConversationKey,
  chat: LinkableChat,
  /** The text that started the conversation; a relink keeps the title it already had. */
  text?: string,
  appName?: string
): LinkedConversation | null {
  const { worktreeId, sessionId } = chat
  const found = findLink(store, key)
  if (found?.link.sessionId === sessionId && found.workspace.worktreeId === worktreeId) {
    return null
  }
  const movedBot = Boolean(found?.link.bot && chat.bot && found.link.bot.botId !== chat.bot.botId)
  const existing = movedBot ? null : found
  const title =
    (existing?.link.startsOver ? undefined : existing?.link.title) ??
    (text === undefined ? '' : externalConversationTitle(key.source, text))
  // Sends follow the first link found, and events and replies name a chat's conversation by its pane.
  // A bot's chat is the exception: its Home chat answers whichever conversation wrote to it last.
  // A bot's own thread is new to the owner until its chat is first opened; a relink keeps that.
  const seenAt = existing ? existing.link.seenAt : chat.bot?.kind === 'bot' ? null : undefined
  const workspace = { worktreeId, sshHostId: null }
  const base = chatLink(key, chat)
  const adoptedTurn = readLinks(store, workspace).find(
    (link) => link.sessionId === sessionId && link.paneKey === base.paneKey
  )?.adoptedTurn
  const kept = existing?.link
  const slackPlace =
    key.source === 'slack' && parseSlackPlace(key.externalId) === null
      ? (kept?.slackPlace ?? base.slackPlace ?? found?.link.slackPlace)
      : undefined
  const named = appName ?? found?.link.appName
  const link: ExternalConversationLink = {
    ...base,
    ...earlierChatsOf(kept),
    ...(kept?.compacting ? { compacting: kept.compacting } : {}),
    ...(named ? { appName: named } : {}),
    ...(slackPlace ? { slackPlace } : kept?.slackPlaceChecked ? { slackPlaceChecked: true } : {}),
    ...(found?.link.teamsChannel ? { teamsChannel: true } : {}),
    // A rebind changes the recipient, never custody of the running turn's private opener.
    ...(adoptedTurn ? { adoptedTurn } : {}),
    // The thread's own facts go with it to its new chat.
    ...(kept?.account && !chat.account ? { account: kept.account } : {}),
    ...(kept?.opener ? { opener: kept.opener } : {}),
    ...(kept?.mirror !== undefined ? { mirror: kept.mirror } : {}),
    ...(kept?.mirrorBlocked ? { mirrorBlocked: kept.mirrorBlocked } : {}),
    ...(kept?.mirrorChosen ? { mirrorChosen: kept.mirrorChosen } : {}),
    ...(kept?.mirrorExternal !== undefined ? { mirrorExternal: kept.mirrorExternal } : {}),
    // Held replies wait on these posts, so both move together.
    ...(kept?.mirrorPosts ? { mirrorPosts: kept.mirrorPosts } : {}),
    ...(kept?.mirrorHeld ? { mirrorHeld: kept.mirrorHeld } : {}),
    ...(kept?.muted ? { muted: kept.muted } : {}),
    ...(kept?.leaveLine !== undefined ? { leaveLine: kept.leaveLine } : {}),
    ...(title ? { title } : {}),
    ...(seenAt !== undefined ? { seenAt } : {})
  }
  if (!chat.bot && (existing || findLinkForPane(store, link.paneKey) !== null)) {
    throw new Error('external_conversation_already_linked')
  }
  if (movedBot) {
    removeLink(store, key)
  }
  writeLink(store, workspace, link)
  return { workspace, link }
}
