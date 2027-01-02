import { botPluginAccounts, type Bot, type BotPluginAccount } from '#shared/bot-types'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { ConnectorActionResponse } from '#shared/connector-action-contract'
import {
  isPluginRef,
  parsePluginConversation,
  parsePluginRef,
  pluginConversationId,
  pluginGroupRef,
  pluginIdPart,
  pluginPlaceRef,
  type PluginRef
} from '#shared/connectors/plugin-chat-accounts'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { inlineUntrusted, quotedPath } from '#shared/quoted-text-fence'
import type { OwnerPlaceTarget } from '../../local-connectors/admission'
import {
  abortedLocalAction,
  USE_REPLY_REFUSAL,
  type LocalActionContext,
  type LocalChatActions
} from '../../local-connectors/chat-actions'
import type { ChatAppOutbox } from './chat-app-outbox'
import {
  ChatAppReach,
  mayReachGroups,
  MOST_GROUPS,
  shownName,
  type ChatAppClosed,
  type ChatAppDest,
  type ChatAppLive
} from './chat-app-reach'
import type { ChatAppStateStore } from './chat-app-state-store'

const LOOKUP_MS = 10_000

type Failure = Extract<ConnectorActionResponse, { ok: false }>
/** `externalId`: the conversation a post goes to. */
/** `away`: accounts that are not connected now. */
type Scope = { lives: ChatAppLive[]; away: BotPluginAccount[] }
type Target = { dest: ChatAppDest; externalId: string }

const fail = (refusal: string, message: string): Failure => ({
  ok: false,
  refusal,
  message: `${message} Nothing sent.`
})
const BAD_REF =
  'That is not a ref of a place. Pass one from `orca chat-app find`, `owner`, or a name.'

type Named = Pick<ChatAppDest, 'names'>
const asShown = (name: string): string =>
  (inlineUntrusted(name, name.length) || name.trim()).toLowerCase()
const asSpaced = (name: string): string => name.replace(/\s+/g, ' ').trim().toLowerCase()
const namedAs = (written: string, read: (name: string) => string) => {
  const wanted = read(written)
  return ({ names }: Named): boolean => names.some((name) => name && read(name) === wanted)
}

export type ChatAppActionDeps = {
  state: ChatAppStateStore
  bot: (botId: string) => Bot | undefined
  outbox: Pick<ChatAppOutbox, 'connectionOf' | 'say'>
  /** Whether an account that is not connected now connects again by itself. */
  comesBack: (account: string) => boolean
}

/** The assistant writes without a question, and looks for places to write to. What it reaches is for
 *  `ChatAppReach` to say, for both alike. */
export class ChatAppActions {
  private readonly reach: ChatAppReach

  constructor(private readonly deps: ChatAppActionDeps) {
    const { state, bot, outbox } = deps
    this.reach = new ChatAppReach({ state, bot, connectionOf: (id) => outbox.connectionOf(id) })
  }

  readonly act: LocalChatActions['act'] = async ({ verb, ref, args }, context) => {
    await this.deps.state.ready()
    const signal = AbortSignal.any([
      AbortSignal.timeout(LOOKUP_MS),
      ...(context.signal ? [context.signal] : [])
    ])
    if (verb !== 'find' && verb !== 'post') {
      return fail('unsupported', `Chat apps of plugins do not support \`${verb}\`.`)
    }
    const lives = this.reach.lives(context.bot, args.workspace)
    if (lives.length === 0) {
      return fail('not_connected', whyNone(context.bot))
    }
    const whom = context.verified ? await context.readIsFor() : { kind: 'unknown' as const }
    if (verb === 'find') {
      const found = await Promise.all(
        lives.map((live) => this.find(live, ref?.trim() ?? '', whom, signal))
      )
      const matches = found.flatMap(({ open }) =>
        open.map((dest) => ({ ref: refOf(dest), label: dest.label }))
      )
      // Somebody else must not learn from it what there is.
      const more =
        whom.kind === 'owner' && found.some(({ isCut }) => isCut)
          ? ' More groups match than are listed: search for more of the name.'
          : ''
      return (
        abortedLocalAction(context.signal) ?? { ok: true, result: { matches, note: NOTE + more } }
      )
    }
    const text = args.text?.trim()
    if (!text) {
      return fail('invalid_args', 'Pass message text to post.')
    }
    // Together, and after the wait above: an account that connects in between would be in neither.
    const scope = {
      lives: this.reach.lives(context.bot, args.workspace),
      away: this.reach.away(context.bot, args.workspace)
    }
    const target = await this.resolve(scope, ref?.trim() ?? '', whom, context.wakingTarget, signal)
    return 'ok' in target
      ? target
      : (abortedLocalAction(context.signal) ?? (await this.post(target, text, whom, context)))
  }

  /** Where a post to the owner goes; null when no account can write to them. `opens`: also a chat of
   *  two that is not there yet. */
  async ownerPlace(bot: Bot, opens: boolean): Promise<OwnerPlaceTarget | null> {
    await this.deps.state.ready()
    let best: OwnerPlaceTarget | null = null
    for (const live of this.reach.lives(bot)) {
      const { account, owner } = live
      const known = this.deps.state.directWith(account.id, owner.id)
      // One is enough: nobody wants a chat opened that then stays empty.
      const chat: string | undefined =
        known ??
        (opens && !best
          ? (await this.directWith(live, owner.id, AbortSignal.timeout(LOOKUP_MS))).chat
          : undefined)
      const lastUsedAt: number = chat === undefined ? 0 : this.deps.state.lastAt(account.id, chat)
      if (chat !== undefined && (!best || lastUsedAt > best.lastUsedAt)) {
        best = {
          source: 'plugin',
          externalId: pluginConversationId({ account: account.id, chat, kind: 'direct' }),
          label: `${owner.name ?? owner.id} (${account.appName})`,
          lastUsedAt
        }
      }
    }
    return best
  }

  private async find(
    live: ChatAppLive,
    query: string,
    whom: BotRequestAsker,
    signal: AbortSignal
  ): Promise<{ open: ChatAppDest[]; isCut: boolean }> {
    const { account, connection } = live
    const searchWords = toSearchWords(query)
    const isWanted = ({ names }: ChatAppDest): boolean => {
      if (searchWords.length === 0) {
        return names.some((name) => name !== undefined)
      }
      const folded = foldSearchText(names.filter(Boolean).join('\n'))
      return searchWords.every((word) => includesComposedSearchText(folded, word))
    }
    const { chats: byApp } = await this.groupsOfApp(live, query, signal)
    const isByApp = new Set(byApp.map(({ id }) => this.deps.state.chatNow(account.id, id)))
    const groups = this.reach
      .groups(live, byApp)
      .filter((dest) => isWanted(dest) || isByApp.has(dest.chat))
    const people = this.reach
      .people(live)
      .filter(
        (dest) =>
          isWanted(dest) &&
          (connection.can.includes('openDirect') ||
            this.deps.state.directWith(account.id, dest.person.id))
      )
    const { open } = await this.reach.open(groups.slice(0, MOST_GROUPS), whom, signal)
    return { open: [...people, ...open], isCut: groups.length > MOST_GROUPS }
  }

  /** `isSilent`: the app gave no answer this time. `isCut`: it may know more than it said. */
  private async groupsOfApp({ connection }: ChatAppLive, text: string, signal: AbortSignal) {
    const said =
      connection.can.includes('find') && text
        ? await connection.find({ text, want: 'groups' }, signal)
        : null
    const chats = said?.kind === 'done' ? (said.chats ?? []) : []
    return {
      chats,
      isSilent: said?.kind === 'unknown' || said?.kind === 'later',
      isCut: said?.kind === 'done' && said.isCut === true
    }
  }

  /** The chat of two with somebody, opened if the app can do that. */
  private async directWith(
    { account, connection }: ChatAppLive,
    person: string,
    signal: AbortSignal
  ): Promise<{ chat?: string; isUnsure?: true; why?: string }> {
    const { state, outbox } = this.deps
    const known = state.directWith(account.id, person)
    if (known !== undefined || !connection.can.includes('openDirect')) {
      return { chat: known }
    }
    const said = await connection.openDirect({ person }, signal)
    if (said.kind === 'never') {
      return { why: said.text }
    }
    if (said.kind !== 'done' || said.chat === undefined) {
      return { isUnsure: true }
    }
    // The account may have gone meanwhile, and the chat may be a group or somebody else's.
    const isTheirs =
      outbox.connectionOf(account.id) === connection &&
      !state.isGroup(account.id, { id: said.chat, kind: 'direct' }) &&
      state.isWith(account.id, said.chat, person)
    return isTheirs ? { chat: said.chat } : {}
  }

  private async resolve(
    scope: Scope,
    written: string,
    whom: BotRequestAsker,
    waking: LocalActionContext['wakingTarget'],
    signal: AbortSignal
  ): Promise<Target | Failure> {
    if (!written) {
      return fail('invalid_args', 'Pass a ref from `orca chat-app find`, `owner`, or a name.')
    }
    const place = isPluginRef(written) ? parsePluginRef(written) : undefined
    if (place === null) {
      return fail('invalid_args', BAD_REF)
    }
    const { named, unsure, isMeant } = place
      ? { named: this.atRef(scope.lives, place) }
      : await this.byName(scope, written, whom, signal)
    const { open, closed } = await this.reach.open(named, whom, signal)
    if (open.length > 1) {
      const list = open.slice(0, 8).map((each) => `  ${refOf(each)}  ${each.label}`)
      return fail(
        'ambiguous',
        `"${shownName(written)}" matches more than one place. Choose one ref:\n${list.join('\n')}\n`
      )
    }
    // The one that is open may only look like a closed one that was meant.
    const [dest] = isMeant ? open.filter(isMeant) : open
    const told = (each?: ChatAppClosed) => each && fail(each.refusal, each.message)
    const unclear = told(closed.find(({ refusal }) => refusal === 'failed')) ?? unsure
    if (!dest || unclear) {
      const why = unclear ?? told(closed[0])
      return whom.kind === 'owner' && why
        ? why
        : fail(
            'refused',
            `This bot may not post to ${quotedPath(written.slice(0, 64))}: it isn't the owner, someone on its Who can ask list, or a group it can write to for whoever asked. Run \`orca chat-app find\`.`
          )
    }
    const externalId =
      dest.kind === 'person' ? await this.directIn(dest, whom, signal) : groupPlace(dest, place)
    if (typeof externalId !== 'string') {
      return externalId
    }
    // There the assistant answers.
    const isWaking =
      waking?.key.source === 'plugin' && waking.key.externalId === this.goesOnAs(externalId)
    return isWaking
      ? { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
      : { dest, externalId }
  }

  private atRef(lives: ChatAppLive[], { account, chat, kind }: PluginRef): ChatAppDest[] {
    const live = lives.find((each) => each.account.id === account)
    if (!live) {
      return []
    }
    return kind === 'person' || kind === 'direct'
      ? this.reach
          .people(live)
          .filter(({ person }) =>
            kind === 'person'
              ? person.id === chat
              : this.deps.state.directWith(account, person.id) === chat
          )
      : [this.reach.groupAt(live, chat)]
  }

  /** `unsure`: another place may have that name. What Orca heard of groups is one more source, and no
   *  reason not to ask. `isMeant`: false for a place that only looks like another one. */
  private async byName(
    { lives, away }: Scope,
    written: string,
    whom: BotRequestAsker,
    signal: AbortSignal
  ): Promise<{
    named: ChatAppDest[]
    unsure?: Failure
    isMeant?: (dest: ChatAppDest) => boolean
  }> {
    const people = lives.flatMap((live) => this.reach.people(live))
    if (written.toLowerCase() === 'owner') {
      return { named: people.filter(({ isOwner }) => isOwner) }
    }
    const asked = await Promise.all(
      lives
        .filter(({ account }) => mayReachGroups(account, whom))
        .map(async (live) => ({ live, ...(await this.groupsOfApp(live, written, signal)) }))
    )
    const groups = asked.flatMap(({ live, chats }) => this.reach.groups(live, chats))
    const places = [...people, ...groups]
    const remembered = [...lives.map(({ account }) => account), ...away].flatMap(
      ({ id: account }) => {
        const listed = new Set(
          groups.filter(({ live }) => live.account.id === account).map(({ chat }) => chat)
        )
        return this.deps.state.knownGroups(account).filter(({ id }) => !listed.has(id))
      }
    )
    const known = [...places, ...remembered.map(({ id, name }) => ({ names: [name, id] }))]
    const isWritten = namedAs(written, (name) => name.toLowerCase())
    // Lists show names without hidden characters, and a bot writes what it was shown. A name that is
    // never shown so, like "[Ops]", means no other place; only its spacing may differ.
    const isOriginal = asShown(written) !== asSpaced(written)
    const isNamed =
      asShown(written) !== written.toLowerCase() && known.some(isWritten)
        ? isWritten
        : namedAs(written, isOriginal ? asSpaced : asShown)
    const isOnlyOne = known.filter(isNamed).length === 1
    const named = places.filter(isNamed)
    const gone = away.filter((account) => mayReachGroups(account, whom))
    // Signed out, but a group it had is still a second place of that name.
    const signedOut = gone.find(({ id: account }) =>
      this.deps.state.knownGroups(account).some(({ id, name }) => isNamed({ names: [name, id] }))
    )
    const silent =
      gone.find(({ id }) => this.deps.comesBack(id)) ??
      asked.find(({ isSilent }) => isSilent)?.live.account
    const isCut = named.length > MOST_GROUPS || asked.some((each) => each.isCut)
    return {
      named: named.slice(0, MOST_GROUPS),
      isMeant: (dest) => isOnlyOne || isWritten(dest),
      ...(silent
        ? {
            unsure: fail(
              'failed',
              `${shownName(silent.appName)} can't say right now which groups have that name. Try again, or pass a ref from \`orca chat-app find\`.`
            )
          }
        : signedOut
          ? {
              unsure: fail(
                'ambiguous',
                `${shownName(signedOut.appName)} has a group of that name, but is not connected. Pass a ref from \`orca chat-app find\` to post to another one.`
              )
            }
          : isCut
            ? {
                unsure: fail(
                  'ambiguous',
                  'More groups match than can be checked. Pass a ref from `orca chat-app find`.'
                )
              }
            : {})
    }
  }

  private async directIn(
    { live, person, label }: Extract<ChatAppDest, { kind: 'person' }>,
    whom: BotRequestAsker,
    signal: AbortSignal
  ): Promise<string | Failure> {
    const { id: account, appName } = live.account
    const { chat, isUnsure, why } = await this.directWith(live, person.id, signal)
    if (chat !== undefined) {
      return pluginConversationId({ account, chat, kind: 'direct' })
    }
    const said = why && whom.kind === 'owner' ? ` ${appName} says: ${shownName(why)}.` : ''
    return isUnsure
      ? fail('failed', `${appName} didn't open a chat with ${label}. Try again.`)
      : fail('refused', `${label} can't be messaged yet: they must message this bot first.${said}`)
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
    { dest, externalId }: Target,
    text: string,
    whom: BotRequestAsker,
    { signal }: Pick<LocalActionContext, 'signal'>
  ): Promise<ConnectorActionResponse> {
    const { live, label } = dest
    const { appName, id: account } = live.account
    const { chat, kind, id } = parsePluginConversation(externalId)
    const goesOn = this.goesOnAs(externalId)
    const said = await this.deps.outbox.say(account, goesOn, text, {
      ...(kind === 'reply' && id ? { replyTo: { chat, message: id } } : {}),
      // Whoever answers it goes on in the conversation that it was written under.
      ...(goesOn !== externalId ? { joins: true } : {}),
      before: async () => !signal?.aborted && this.reach.stillOpen(dest)
    })
    if (said.kind === 'done') {
      // A thread that is gone: the post stands in the chat by itself.
      const isOutside = kind !== 'thread' || said.sentTo === undefined
      const own =
        isOutside && said.id && kind !== 'direct'
          ? pluginConversationId({ account, chat: said.chat ?? chat, kind: 'reply', id: said.id })
          : externalId
      return { ok: true, result: { target: { ref: pluginPlaceRef(own), label } } }
    }
    if (said.kind === 'unknown') {
      return {
        ok: false,
        refusal: 'post_uncertain',
        message: `${appName} didn't finish answering, so the post to ${label} may have gone through. Check the chat before trying again.`
      }
    }
    const why =
      said.kind === 'never'
        ? `${appName} refused to post to ${label}${said.text && whom.kind === 'owner' ? `: ${shownName(said.text)}` : ''}.`
        : `${appName} can't take a post to ${label} right now. Try again later.`
    return said.before
      ? {
          ok: false,
          refusal: 'post_uncertain',
          message: `${why} The first ${said.before} of its messages arrived, the rest did not: do not send those again.`
        }
      : fail(said.kind === 'never' ? 'refused' : 'rate_limited', why)
  }
}

function whyNone(bot: Bot): string {
  const names = botPluginAccounts(bot).map(({ appName }) => appName)
  return names.length === 0
    ? 'No chat app of a plugin is connected to this bot.'
    : `${[...new Set(names)].join(', ')}: not connected right now, without an owner yet, or an app where a bot only answers.`
}

function refOf(dest: ChatAppDest): string {
  const { account } = dest.live
  return dest.kind === 'group'
    ? pluginGroupRef(account.id, dest.chat)
    : pluginPlaceRef(`${account.id}:${pluginIdPart(dest.person.id)}:person`)
}

/** The group itself, or the thread or message in it that the ref names. */
const groupPlace = ({ live, chat }: Extract<ChatAppDest, { kind: 'group' }>, place?: PluginRef) =>
  place?.kind === 'thread' || place?.kind === 'reply'
    ? pluginConversationId({ ...place, kind: place.kind })
    : pluginGroupRef(live.account.id, chat).slice('plugin:'.length)

const NOTE =
  'Lists the owner, people on Who can ask, and groups the bot has seen that its owner is in or that are on Who can ask, as far as whoever asked is in them.'
