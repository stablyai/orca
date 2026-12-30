import {
  botMembersFrom,
  botPluginAccounts,
  type Bot,
  type BotPluginAccount
} from '#shared/bot-types'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import { mapSettledWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { pluginWorkspaceRef } from '#shared/connectors/plugin-chat-accounts'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { inlineUntrusted } from '#shared/quoted-text-fence'
import { withGroupIdsNow } from '../../local-connectors/moved-groups'
import { localGroupAllowed, localSenderRole } from '../../local-connectors/sender-role'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import type { ChatAppStateStore } from './chat-app-state-store'

export const MOST_GROUPS = 50
const LOOKUPS_AT_ONCE = 5

type Person = ChatIncoming['sender']
/** An account that can write now. */
export type ChatAppLive = {
  account: BotPluginAccount
  owner: Person
  bot: Bot
  connection: PluginChatConnection
}
export type ChatAppPersonDest = {
  kind: 'person'
  live: ChatAppLive
  label: string
  names: (string | undefined)[]
  person: Person
  isOwner: boolean
}
export type ChatAppGroupDest = {
  kind: 'group'
  live: ChatAppLive
  label: string
  names: (string | undefined)[]
  chat: string
}
export type ChatAppDest = ChatAppPersonDest | ChatAppGroupDest
/** Why a turn does not reach a place. The owner is told; for everybody else it is as if the place
 *  were not there. */
export type ChatAppClosed = { refusal: 'refused' | 'no_permission' | 'failed'; message: string }

export type ChatAppReachDeps = {
  state: ChatAppStateStore
  bot: (botId: string) => Bot | undefined
  connectionOf: (account: string) => PluginChatConnection | undefined
}

export const shownName = (text: string): string => inlineUntrusted(text, 64)

/** Whether a turn reaches any group of that account. */
export const mayReachGroups = ({ id }: BotPluginAccount, whom: BotRequestAsker): boolean =>
  whom.kind === 'owner' ||
  (whom.kind === 'person' && whom.source === 'plugin' && whom.workspaceId === id)

/** Where a turn may write. The owner's reaches the owner, people on Who can ask, and groups that the
 *  owner is in or that are on that list; the turn of one other person only those of the groups that
 *  this person is in too, and that of anybody else no group. Only the app itself says who is in a
 *  group, and nothing that a plugin finds widens this. */
export class ChatAppReach {
  constructor(private readonly deps: ChatAppReachDeps) {}

  lives(saved: Bot, workspace?: string): ChatAppLive[] {
    const bot = withGroupIdsNow(saved, 'plugin', this.deps.state.movedGroups)
    return botPluginAccounts(bot).flatMap((account) => {
      const connection = this.deps.connectionOf(account.id)
      const isMeant = workspace === undefined || workspace === pluginWorkspaceRef(account.id)
      return isMeant && account.owner && connection?.limits.writesFirst
        ? [{ account, owner: account.owner, bot, connection }]
        : []
    })
  }

  /** Accounts of these that are not connected now, and so cannot say what they know. */
  away(bot: Bot, workspace?: string): BotPluginAccount[] {
    return botPluginAccounts(bot).filter(
      ({ id, owner }) =>
        owner &&
        !this.deps.connectionOf(id) &&
        (workspace === undefined || workspace === pluginWorkspaceRef(id))
    )
  }

  /** The people who may ask. Only the app knows the others, and those are not reachable. */
  people(live: ChatAppLive): ChatAppPersonDest[] {
    const { account, owner, bot } = live
    const met = new Map(this.deps.state.people(account.id).map((person) => [person.id, person]))
    const listed = botMembersFrom(bot.members, 'plugin').filter(
      ({ id, kind, workspaceId }) =>
        kind === undefined && workspaceId === account.id && id !== owner.id
    )
    return [owner, ...listed].map((entry) => {
      const { name, handle } = { ...entry, ...met.get(entry.id) }
      const isOwner = entry.id === owner.id
      const more = [handle, isOwner ? 'owner' : undefined, account.appName].filter(Boolean)
      const label = `${shownName(name ?? entry.id)} (${more.map((part) => shownName(part!)).join(', ')})`
      const person = { id: entry.id, name }
      return { live, kind: 'person', person, isOwner, label, names: [name, handle, entry.id] }
    })
  }

  /** The groups that Orca had a message from, and `found` by the app; those on Who can ask first. */
  groups(live: ChatAppLive, found: ChatIncoming['chat'][] = []): ChatAppGroupDest[] {
    const { state } = this.deps
    const { account, bot } = live
    const byId = new Map(state.groupsOf(account.id).map((chat) => [chat.id, chat]))
    for (const { id, kind, name } of found) {
      const now = state.chatNow(account.id, id)
      if (kind === 'group') {
        state.called(account.id, { id: now, kind, name })
        byId.set(now, state.group(account.id, now))
      }
    }
    const isListed = ({ chat }: ChatAppGroupDest) =>
      Number(localGroupAllowed(bot, 'plugin', account.id, chat))
    return [...byId.values()]
      .map((chat) => this.group(live, chat))
      .toSorted((a, b) => isListed(b) - isListed(a))
  }

  groupAt(live: ChatAppLive, chat: string): ChatAppGroupDest {
    const { state } = this.deps
    const { id } = live.account
    return this.group(live, state.group(id, state.chatNow(id, chat)))
  }

  /** What of these the turn reaches, and why not the others. */
  async open<T extends ChatAppDest>(
    dests: readonly T[],
    whom: BotRequestAsker,
    signal: AbortSignal
  ): Promise<{ open: T[]; closed: ChatAppClosed[] }> {
    const checked = await mapSettledWithConcurrency(dests, LOOKUPS_AT_ONCE, async (dest) =>
      dest.kind === 'group' ? this.closed(dest, whom, signal) : null
    )
    const why = checked.map((each) => (each.status === 'fulfilled' ? each.value : UNSURE))
    return {
      open: dests.filter((_dest, index) => why[index] === null),
      closed: why.filter((each) => each !== null)
    }
  }

  /** Right before a post goes: nothing that allowed it may have changed. The app is not asked again. */
  stillOpen({ live, ...dest }: ChatAppDest): boolean {
    const { account, connection, bot, owner } = live
    const saved = this.deps.bot(bot.id)
    if (!saved || this.deps.connectionOf(account.id) !== connection) {
      return false
    }
    const now = withGroupIdsNow(saved, 'plugin', this.deps.state.movedGroups)
    const isOwned = botPluginAccounts(now).some(
      (each) => each.id === account.id && each.owner?.id === owner.id
    )
    // Both with the ids of now: the group may have moved since it was looked at.
    const before = withGroupIdsNow(bot, 'plugin', this.deps.state.movedGroups)
    const isListed = (by: Bot) =>
      dest.kind === 'group' &&
      localGroupAllowed(by, 'plugin', account.id, this.deps.state.chatNow(account.id, dest.chat))
    return (
      isOwned &&
      (dest.kind === 'person'
        ? localSenderRole(now, 'plugin', account.id, owner.id, dest.person.id) !== null
        : isListed(now) || !isListed(before))
    )
  }

  private group(live: ChatAppLive, { id, name }: ChatIncoming['chat']): ChatAppGroupDest {
    const label = `${shownName(name ?? id)} (group, ${shownName(live.account.appName)})`
    return { live, kind: 'group', chat: id, label, names: [name, id] }
  }

  private async closed(
    dest: ChatAppGroupDest,
    whom: BotRequestAsker,
    signal: AbortSignal
  ): Promise<ChatAppClosed | null> {
    const { live, chat, label } = dest
    const { account, bot, owner } = live
    if (this.deps.state.isDirect(account.id, chat)) {
      return { refusal: 'refused', message: `${label} is a chat of two people.` }
    }
    if (!mayReachGroups(account, whom)) {
      return { refusal: 'no_permission', message: `This turn is not for one person of ${label}.` }
    }
    const { appName } = account
    // The owner chose a group on Who can ask themselves.
    const isListed = localGroupAllowed(bot, 'plugin', account.id, chat)
    for (const person of [
      ...(isListed ? [] : [owner.id]),
      ...(whom.kind === 'person' && whom.userId !== owner.id ? [whom.userId] : [])
    ]) {
      const said = await this.isMember(dest, person, signal)
      if (said === 'unsure') {
        return {
          refusal: 'failed',
          message: `${appName} didn't say who is in ${label}. Try again.`
        }
      }
      if (said !== 'yes') {
        const message = {
          left: `This bot is not in ${label}. Add it there first.`,
          no: `This bot only posts to groups its owner is in, and ${appName} doesn't show the owner in ${label}.`,
          silent: `${appName} can't say who is in ${label}, so the bot only posts there once the group is on Who can ask.`
        }[said]
        return { refusal: 'no_permission', message }
      }
    }
    return null
  }

  private async isMember(
    { live: { account, connection }, chat }: ChatAppGroupDest,
    person: string,
    signal: AbortSignal
  ): Promise<'yes' | 'no' | 'left' | 'silent' | 'unsure'> {
    if (!connection.can.includes('isMember')) {
      return 'silent'
    }
    const { state } = this.deps
    for (;;) {
      const now = state.chatNow(account.id, chat)
      const said = await connection.isMember({ person, chat: now }, signal)
      // It ends, as a group can only move so many times.
      if (said.kind !== 'never' || state.chatNow(account.id, chat) === now) {
        return said.kind === 'never'
          ? 'left'
          : said.kind !== 'done' || said.member === undefined
            ? 'unsure'
            : said.member
              ? 'yes'
              : 'no'
      }
    }
  }
}

const UNSURE: ChatAppClosed = { refusal: 'failed', message: 'The chat app gave no answer.' }
