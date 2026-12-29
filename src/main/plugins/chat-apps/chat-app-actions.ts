import {
  botMembersFrom,
  botPluginAccounts,
  type Bot,
  type BotPluginAccount
} from '#shared/bot-types'
import { mapSettledWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { ConnectorActionResponse } from '#shared/connector-action-contract'
import {
  isPluginRef,
  parsePluginConversation,
  pluginConversationId,
  pluginGroupRef,
  pluginIdPart,
  pluginPlaceRef,
  pluginWorkspaceRef
} from '#shared/connectors/plugin-chat-accounts'
import type { ChatDone, ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { inlineUntrusted } from '#shared/quoted-text-fence'
import type { OwnerPlaceTarget } from '../../local-connectors/admission'
import {
  abortedLocalAction,
  USE_REPLY_REFUSAL,
  type LocalActionContext,
  type LocalChatActions
} from '../../local-connectors/chat-actions'
import { withGroupIdsNow } from '../../local-connectors/moved-groups'
import { localGroupAllowed, localSenderRole } from '../../local-connectors/sender-role'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import type { ChatAppOutbox } from './chat-app-outbox'
import type { ChatAppStateStore } from './chat-app-state-store'

const LOOKUP_MS = 10_000
const MOST_GROUPS = 50
const LOOKUPS_AT_ONCE = 5

type Failure = Extract<ConnectorActionResponse, { ok: false }>
type Person = ChatIncoming['sender']
/** An account that can write now. */
type Live = {
  account: BotPluginAccount
  owner: Person
  bot: Bot
  connection: PluginChatConnection
}
/** `externalId`: the conversation a post goes to. */
type Dest = { live: Live; label: string; names: (string | undefined)[] } & (
  | { kind: 'person'; person: Person; isOwner: boolean }
  | { kind: 'group'; chat: string }
)

const fail = (refusal: string, message: string): Failure => ({
  ok: false,
  refusal,
  message: `${message} Nothing sent.`
})
const shown = (text: string): string => inlineUntrusted(text, 64)

export type ChatAppActionDeps = {
  state: ChatAppStateStore
  outbox: Pick<ChatAppOutbox, 'connectionOf' | 'say'>
}

/** The assistant writes without a question, and looks for people and groups to write to: the owner,
 *  people on Who can ask, and groups that the owner is in or that are on Who can ask. What a plugin
 *  finds cannot widen this. */
export class ChatAppActions {
  constructor(private readonly deps: ChatAppActionDeps) {}

  readonly act: LocalChatActions['act'] = async ({ verb, ref, args }, context) => {
    await this.deps.state.ready()
    const signal = AbortSignal.any([
      AbortSignal.timeout(LOOKUP_MS),
      ...(context.signal ? [context.signal] : [])
    ])
    if (verb !== 'find' && verb !== 'post') {
      return fail('unsupported', `Chat apps of plugins do not support \`${verb}\`.`)
    }
    const lives = this.livesOf(context.bot, args.workspace)
    if (lives.length === 0) {
      return fail('not_connected', this.whyNone(context.bot))
    }
    if (verb === 'find') {
      const found = await Promise.all(lives.map((live) => this.find(live, ref?.trim(), signal)))
      const matches = found.flat().map((dest) => ({ ref: this.refOf(dest), label: dest.label }))
      return abortedLocalAction(context.signal) ?? { ok: true, result: { matches, note: NOTE } }
    }
    const text = args.text?.trim()
    if (!text) {
      return fail('invalid_args', 'Pass message text to post.')
    }
    const target = await this.resolve(lives, ref?.trim() ?? '', context, signal)
    return 'ok' in target
      ? target
      : (abortedLocalAction(context.signal) ?? (await this.post(target, text)))
  }

  /** Where a post to the owner goes; null when no account can write first. */
  async ownerPlace(bot: Bot): Promise<OwnerPlaceTarget | null> {
    await this.deps.state.ready()
    const places = await Promise.all(
      this.livesOf(bot).map(async (live): Promise<OwnerPlaceTarget | null> => {
        const { account, owner } = live
        const chat = await this.directWith(live, owner.id, AbortSignal.timeout(LOOKUP_MS))
        return typeof chat === 'string'
          ? {
              source: 'plugin',
              externalId: pluginConversationId({ account: account.id, chat, kind: 'direct' }),
              label: `${owner.name ?? owner.id} (${account.appName})`,
              lastUsedAt: this.deps.state.lastAt(account.id, chat)
            }
          : null
      })
    )
    return places
      .filter((place) => place !== null)
      .reduce<OwnerPlaceTarget | null>(
        (best, next) => (best && best.lastUsedAt >= next.lastUsedAt ? best : next),
        null
      )
  }

  private livesOf(saved: Bot, workspace?: string): Live[] {
    const { state, outbox } = this.deps
    const bot = withGroupIdsNow(saved, 'plugin', state.movedGroups)
    return botPluginAccounts(bot).flatMap((account) => {
      const connection = outbox.connectionOf(account.id)
      const isMeant = workspace === undefined || workspace === pluginWorkspaceRef(account.id)
      return isMeant && account.owner && connection?.limits.writesFirst
        ? [{ account, owner: account.owner, bot, connection }]
        : []
    })
  }

  private whyNone(bot: Bot): string {
    const names = botPluginAccounts(bot).map(({ appName }) => appName)
    return names.length === 0
      ? 'No chat app of a plugin is connected to this bot.'
      : `${[...new Set(names)].join(', ')}: not connected right now, without an owner yet, or an app where a bot only answers.`
  }

  /** The people who may ask, by name. Only the app knows the others, and those are not reachable. */
  private peopleOf(live: Live): Dest[] {
    const { account, owner, bot } = live
    const { state } = this.deps
    const met = new Map(state.people(account.id).map((person) => [person.id, person]))
    const listed = botMembersFrom(bot.members, 'plugin').filter(
      ({ id, kind, workspaceId }) =>
        kind !== 'group' && workspaceId === account.id && id !== owner.id
    )
    return [owner, ...listed].map((entry) => {
      const { name, handle } = { ...entry, ...met.get(entry.id) }
      const isOwner = entry.id === owner.id
      const more = [handle, isOwner ? 'owner' : undefined, account.appName].filter(Boolean)
      const label = `${shown(name ?? entry.id)} (${more.map((part) => shown(part!)).join(', ')})`
      const person = { id: entry.id, name }
      return { live, kind: 'person', person, isOwner, label, names: [name, handle, entry.id] }
    })
  }

  private groupOf(live: Live, { id, name }: ChatIncoming['chat']): Dest {
    const label = `${shown(name ?? id)} (group, ${shown(live.account.appName)})`
    return { live, kind: 'group', chat: id, label, names: [name, id] }
  }

  private async find(live: Live, query: string | undefined, signal: AbortSignal): Promise<Dest[]> {
    const { state } = this.deps
    const { account, connection } = live
    const wanted = query?.toLowerCase() ?? ''
    const isWanted = ({ names }: Dest) =>
      names.some((name) => name?.toLowerCase().includes(wanted) ?? false)
    const said =
      connection.can.includes('find') && query !== undefined
        ? await connection.find(query, signal)
        : null
    const { people = [], chats = [] } = said?.kind === 'done' ? said : {}
    const byApp = new Set(people.map(({ id }) => id))
    const known = state.groupsOf(account.id).map((chat) => this.groupOf(live, chat))
    const groups = new Map(
      [
        ...chats.filter(({ kind }) => kind === 'group').map((chat) => this.groupOf(live, chat)),
        ...known.filter(isWanted)
      ].map((dest) => [dest.kind === 'group' ? dest.chat : '', dest])
    )
    const checked = await mapSettledWithConcurrency(
      [...groups.values()].slice(0, MOST_GROUPS),
      LOOKUPS_AT_ONCE,
      async (dest) => (dest.kind === 'group' && !(await this.closed(dest, signal)) ? [dest] : [])
    )
    const reachable = this.peopleOf(live).filter(
      (dest) =>
        dest.kind === 'person' &&
        (isWanted(dest) || byApp.has(dest.person.id)) &&
        (connection.can.includes('openDirect') || state.directWith(account.id, dest.person.id))
    )
    return [
      ...reachable,
      ...checked.flatMap((each) => (each.status === 'fulfilled' ? each.value : []))
    ]
  }

  /** Why nothing may be posted in a group, or null. */
  private async closed(
    { live, chat, label }: Extract<Dest, { kind: 'group' }>,
    signal: AbortSignal
  ): Promise<Failure | null> {
    const { state } = this.deps
    const { account, bot, owner, connection } = live
    if (state.isDirect(account.id, chat)) {
      return fail('refused', `${label} is a chat of two people.`)
    }
    // The owner chose a group on Who can ask themselves.
    if (localGroupAllowed(bot, 'plugin', account.id, chat)) {
      return null
    }
    const notThere = `This bot only posts to groups its owner is in, and ${account.appName} doesn't show the owner in ${label}.`
    if (!connection.can.includes('canSee')) {
      const wasThere = state.nameIn(account.id, state.homeOf(account.id, chat), owner.id)
      return wasThere === undefined ? fail('no_permission', notThere) : null
    }
    const said = await connection.canSee(owner.id, chat, signal)
    return said.kind === 'done' && said.sees
      ? null
      : said.kind === 'done'
        ? fail('no_permission', notThere)
        : said.kind === 'never'
          ? fail('no_permission', `This bot is no longer in ${label}.`)
          : fail('failed', `${account.appName} didn't say who is in ${label}. Try again.`)
  }

  /** The chat of two with somebody, opened if the app can do that. */
  private async directWith(
    { account, connection }: Live,
    person: string,
    signal: AbortSignal
  ): Promise<string | ChatDone> {
    const { state } = this.deps
    const known = state.directWith(account.id, person)
    if (known !== undefined || !connection.can.includes('openDirect')) {
      return known ?? { kind: 'never', why: 'refused', text: undefined }
    }
    const said = await connection.openDirect(person, signal)
    if (said.kind !== 'done' || said.chat === undefined) {
      return said.kind === 'done' ? { kind: 'unknown' } : said
    }
    if (state.isGroup(account.id, { id: said.chat, kind: 'direct' })) {
      return { kind: 'never', why: 'refused', text: undefined }
    }
    state.metIn(account.id, said.chat, { id: person })
    return said.chat
  }

  private refOf(dest: Dest): string {
    const { account } = dest.live
    return dest.kind === 'group'
      ? pluginGroupRef(account.id, dest.chat)
      : pluginPlaceRef(`${account.id}:${pluginIdPart(dest.person.id)}:person`)
  }

  private async resolve(
    lives: Live[],
    written: string,
    { wakingTarget }: LocalActionContext,
    signal: AbortSignal
  ): Promise<{ dest: Dest; externalId: string } | Failure> {
    const name = shown(written)
    if (!written) {
      return fail('invalid_args', 'Pass a ref from `orca chat-app find`, `owner`, or a name.')
    }
    const people = lives.flatMap((live) => this.peopleOf(live))
    let dest: Dest | undefined
    let place: string | undefined
    if (isPluginRef(written)) {
      place = written.slice('plugin:'.length)
      const { account, chat, kind } = parsePluginConversation(place)
      const live = lives.find((each) => each.account.id === account)
      dest =
        kind === 'person' || kind === 'direct'
          ? people.find(
              (each) =>
                each.live === live &&
                each.kind === 'person' &&
                (kind === 'person'
                  ? each.person.id === chat
                  : this.deps.state.directWith(account, each.person.id) === chat)
            )
          : live && this.groupAt(live, chat)
    } else {
      const lowered = written.toLowerCase()
      const groups = lives.flatMap((live) =>
        this.deps.state.groupsOf(live.account.id).map((chat) => this.groupOf(live, chat))
      )
      const named = [...people, ...groups].filter((each) =>
        lowered === 'owner'
          ? each.kind === 'person' && each.isOwner
          : each.names.some((known) => known?.toLowerCase() === lowered)
      )
      if (named.length > 1) {
        const list = named.slice(0, 8).map((each) => `  ${this.refOf(each)}  ${each.label}`)
        return fail(
          'ambiguous',
          `"${name}" matches more than one place. Choose one ref:\n${list.join('\n')}\n`
        )
      }
      dest = named[0]
    }
    if (!dest) {
      return fail(
        'refused',
        `This bot may not post to ${name}: it isn't the owner, someone on its Who can ask list, or a group it has seen a message in. Run \`orca chat-app find\`.`
      )
    }
    const { live } = dest
    if (dest.kind === 'group') {
      const refusal = await this.closed(dest, signal)
      if (refusal) {
        return refusal
      }
      const externalId = place ?? pluginGroupRef(live.account.id, dest.chat).slice('plugin:'.length)
      return this.isWaking(externalId, wakingTarget)
        ? { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
        : { dest, externalId }
    }
    if (!localSenderRole(live.bot, 'plugin', live.account.id, live.owner.id, dest.person.id)) {
      return fail('refused', `${dest.label} is not on Who can ask.`)
    }
    const chat = await this.directWith(live, dest.person.id, signal)
    if (typeof chat !== 'string') {
      const why = chat.kind === 'never' ? chat.text : undefined
      return chat.kind === 'never'
        ? fail(
            'refused',
            `${dest.label} can't be messaged yet: they must message this bot first.${why ? ` ${live.account.appName} says: ${shown(why)}.` : ''}`
          )
        : fail(
            'failed',
            `${live.account.appName} didn't open a chat with ${dest.label}. Try again.`
          )
    }
    const externalId = pluginConversationId({ account: live.account.id, chat, kind: 'direct' })
    return this.isWaking(externalId, wakingTarget)
      ? { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
      : { dest, externalId }
  }

  private groupAt(live: Live, chat: string): Dest {
    const now = this.deps.state.chatNow(live.account.id, chat)
    const known = this.deps.state.groupsOf(live.account.id).find(({ id }) => id === now)
    return this.groupOf(live, known ?? { id: now, kind: 'group' })
  }

  /** There the assistant answers. */
  private isWaking(externalId: string, waking: LocalActionContext['wakingTarget']): boolean {
    return waking?.key.source === 'plugin' && waking.key.externalId === this.goesOnAs(externalId)
  }

  /** The conversation that a message or a thread belongs to. */
  private goesOnAs(externalId: string): string {
    const { state } = this.deps
    const { account, chat, kind, id } = parsePluginConversation(externalId)
    const home = state.homeOf(account, chat)
    const known =
      id === undefined
        ? undefined
        : kind === 'thread'
          ? state.conversationOf(account, home, id)
          : state.chainOf(account, chat, id)
    return (
      known ??
      (kind === 'thread' ? pluginConversationId({ account, chat: home, kind, id }) : externalId)
    )
  }

  private async post(
    { dest, externalId }: { dest: Dest; externalId: string },
    text: string
  ): Promise<ConnectorActionResponse> {
    const { live, label } = dest
    const { appName, id: account } = live.account
    const { chat, kind, id } = parsePluginConversation(externalId)
    const goesOn = this.goesOnAs(externalId)
    const said = await this.deps.outbox.say(account, goesOn, text, {
      ...(kind === 'reply' && id ? { replyTo: { chat, message: id } } : {}),
      // Whoever answers it goes on in the conversation that it was written under.
      ...(goesOn !== externalId ? { joins: true } : {})
    })
    switch (said.kind) {
      case 'done': {
        const thread = kind === 'thread' ? externalId : undefined
        const own =
          said.id && kind !== 'direct'
            ? pluginConversationId({ account, chat: said.chat ?? chat, kind: 'reply', id: said.id })
            : externalId
        return { ok: true, result: { target: { ref: pluginPlaceRef(thread ?? own), label } } }
      }
      case 'later':
        return fail('rate_limited', `${appName} can't take a post right now. Try again later.`)
      case 'never':
        return fail(
          'refused',
          `${appName} refused to post to ${label}${said.text ? `: ${shown(said.text)}` : ''}.`
        )
      case 'unknown':
        return {
          ok: false,
          refusal: 'post_uncertain',
          message: `${appName} didn't finish answering, so the post to ${label} may have gone through. Check the chat before trying again.`
        }
    }
  }
}

const NOTE =
  'Lists the owner, people on Who can ask, and groups the bot has seen that its owner is in or that are on Who can ask.'
