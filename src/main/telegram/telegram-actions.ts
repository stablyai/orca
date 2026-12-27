// LocalChatActions adapter for Telegram: places, capabilities, find, and post.
import { botMembersFrom, botTelegramBots, type Bot } from '../../shared/bot-types'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { ConnectorActionResponse } from '../../shared/connector-action-contract'
import { normalizeTelegramUsername } from '../../shared/connector-bot-telegram-contract'
import { inlineUntrusted } from '../../shared/quoted-text-fence'
import { localGroupAllowed, localSenderRole } from '../local-connectors/sender-role'
import { abortedLocalAction, type LocalChatActions } from '../local-connectors/chat-actions'
import { localLinksState } from '../local-connectors/local-links-state'
import { isPrivateTelegramChatId } from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramBotCredential } from './telegram-credential-store'
import { handleTelegramRead } from './telegram-action-read-download'
import { isGroupMember, telegramHearingNote, telegramTriggerRef } from './telegram-message-triggers'
import { telegramConnectorOn } from './telegram-switch'
import {
  formatTelegramChatRef,
  formatTelegramWorkspaceRef,
  mapTelegramActionError,
  parseTelegramRef,
  resolveTelegramHost,
  sendTelegramActionPost,
  telegramGroupLeft,
  telegramLinkProblem,
  type PostableTelegramRef,
  type TelegramActionHost
} from './telegram-action-refs'

type Dest = {
  botId: string
  client: TelegramBotApiClient
  chatId: number
  kind: 'owner' | 'member' | 'group'
  name: string
  username?: string
  label: string
  seen: boolean
  lastSeenAt: number
}
type Failure = Extract<ConnectorActionResponse, { ok: false }>

const FIND_NOTE =
  'Telegram lists the owner, seen people on Who can ask, and groups it is in with its owner or that are on Who can ask, once it has seen a message there. Telegram does not let bots message anyone who has not messaged the bot first.'
const CHAT_ID = /^-?[1-9]\d{0,15}$/
const fail = (refusal: string, message: string): Failure => ({ ok: false, refusal, message })

const MAX_GROUPS = 50
const LOOKUPS_AT_ONCE = 5
const LOOKUP_TIMEOUT_MS = 10_000

type Link = {
  botId: string
  client: TelegramBotApiClient
  cred: TelegramBotCredential
  ownerUserId: string
  tag: string
}
type GroupPlace = {
  link: Link
  chatId: number
  /** Null when Telegram didn't say. */
  name: string | null
  /** Why nothing may be posted there; only a clear yes leaves it out. */
  refusal?: Failure
}

function activeLinks(host: TelegramActionHost, bot: Bot, workspaceRef?: string): Link[] | string {
  const links = botTelegramBots(bot)
  if (!links.length) {
    return 'This bot has no Telegram bot connected.'
  }
  const ws = workspaceRef ? parseTelegramRef(workspaceRef) : undefined
  if (workspaceRef && ws?.kind !== 'workspace') {
    return 'Pass a Telegram workspace ref from `orca bot connectors` to --workspace.'
  }
  const scoped =
    ws?.kind === 'workspace' ? links.filter((tb) => tb.telegramBotId === ws.telegramBotId) : links
  if (!scoped.length) {
    return "That Telegram bot isn't connected to this bot."
  }
  const active = scoped.flatMap(({ telegramBotId: botId, botUsername }) => {
    const cred = host.getCredential(botId)
    const client = host.getClient(botId)
    const tag = links.length > 1 ? `@${botUsername}` : ''
    return cred && client && cred.botId === bot.id
      ? [{ botId, client, cred, ownerUserId: cred.ownerUserId ?? '', tag }]
      : []
  })
  if (!active.length) {
    return "This bot's Telegram connection isn't ready right now. Check Connectors → Telegram."
  }
  const claimed = active.filter(({ ownerUserId }) => isPrivateTelegramChatId(ownerUserId))
  return claimed.length
    ? claimed
    : "No one has claimed this bot in Telegram yet, so it can't write to anyone. Ask your owner to finish connecting it under Connectors → Telegram."
}

function listPeople(host: TelegramActionHost, bot: Bot, links: readonly Link[]): Dest[] {
  const out: Dest[] = []
  for (const { botId, client, cred, ownerUserId, tag } of links) {
    const { ownerName, ownerUsername } = cred
    const people = new Map(host.stateStore.listPeople(botId).map((p) => [p.userId, p]))
    const seenIds = new Set<string>([ownerUserId])
    const addPerson = (
      kind: 'owner' | 'member',
      id: string,
      rawName?: string,
      rawHandle?: string
    ) => {
      const p = people.get(id)
      const name =
        inlineUntrusted((kind === 'owner' ? p?.name || rawName : rawName || p?.name) || id, 64) ||
        id
      const username = normalizeTelegramUsername((p ? p.username : rawHandle) ?? '') || undefined
      const meta = [
        ...(username ? [`@${username}`] : []),
        ...(kind === 'owner' ? ['owner'] : []),
        ...(tag ? [tag] : [])
      ]
      out.push({
        botId,
        client,
        chatId: Number(id),
        kind,
        name,
        username,
        label: meta.length ? `${name} (${meta.join(', ')})` : name,
        seen: kind === 'owner' || (p !== undefined && p.seenInDm !== false),
        lastSeenAt: p?.lastSeenAt ?? 0
      })
    }
    addPerson('owner', ownerUserId, ownerName, ownerUsername)
    for (const m of botMembersFrom(bot.members, 'telegram')) {
      if (
        m.workspaceId === botId &&
        !seenIds.has(m.id) &&
        isPrivateTelegramChatId(m.id) &&
        localSenderRole(bot, 'telegram', botId, ownerUserId, m.id)
      ) {
        seenIds.add(m.id)
        addPerson('member', m.id, m.name)
      }
    }
  }
  return out
}

/** Null for a channel. */
async function lookUpGroup(
  link: Link,
  listed: boolean,
  chatId: number,
  signal: AbortSignal
): Promise<GroupPlace | null> {
  const { client, botId, ownerUserId } = link
  let name: string | null = null
  const refused = (message: string, refusal = 'no_permission'): GroupPlace => {
    return { link, chatId, name, refusal: { ok: false, refusal, message } }
  }
  try {
    const chat = await client.getChat(chatId, signal)
    if (chat.type !== 'group' && chat.type !== 'supergroup') {
      return null
    }
    name = inlineUntrusted(chat.title ?? '', 64) || String(chatId)
    // Telegram still names a group that removed the bot.
    if (!(await isGroupMember(client, chatId, botId, signal))) {
      return refused(telegramGroupLeft(name))
    }
    // The owner chose a group on Who can ask themselves.
    return listed || (await isGroupMember(client, chatId, ownerUserId, signal))
      ? { link, chatId, name }
      : refused(
          `This bot only posts to groups its owner is in, as anyone can add it to a group, and Telegram doesn't show the owner in ${name}. Nothing sent.`
        )
  } catch (error) {
    if (error instanceof TelegramApiError && [400, 403].includes(error.httpStatus)) {
      name = String(chatId)
      // An upgraded group is listed under its new id.
      if (error.migrateToChatId === undefined) {
        return refused(telegramGroupLeft('that Telegram group'))
      }
    }
    const { refusal, message } = mapTelegramActionError(error)
    return refusal === 'post_uncertain'
      ? refused("Telegram didn't answer. Nothing sent. Try again.", 'failed')
      : refused(message, refusal)
  }
}

/** Only groups a message was seen in: the newest, and any on Who can ask. */
async function lookUpTelegramGroups(
  bot: Bot,
  links: readonly Link[],
  listGroupChats: (botId: string) => readonly number[],
  only?: number
): Promise<GroupPlace[]> {
  const limited = AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
  const wanted = links.flatMap((link) =>
    [...new Set(listGroupChats(link.botId))]
      .map((chatId) => {
        const listed = localGroupAllowed(bot, 'telegram', link.botId, String(chatId))
        return { link, chatId, listed }
      })
      .filter((each, i) => i < MAX_GROUPS || each.listed)
      .filter(({ chatId }) => only === undefined || chatId === only)
  )
  const lookUp = ({ link, chatId, listed }: (typeof wanted)[number]) =>
    lookUpGroup(link, listed, chatId, limited)
  return (await mapWithConcurrency(wanted, LOOKUPS_AT_ONCE, lookUp)).filter((g) => g !== null)
}

function matchDestinations(entries: readonly Dest[], rawQuery?: string, seenOnly = false) {
  const q = (rawQuery ?? '').trim()
  const personOnly = q.startsWith('@')
  const needle = (personOnly ? normalizeTelegramUsername(q) : q).toLowerCase()
  const isExact = (e: Dest) =>
    Boolean(needle) &&
    (e.username?.toLowerCase() === needle ||
      (!personOnly && (e.name.toLowerCase() === needle || String(e.chatId) === needle)))
  return entries
    .filter(
      (e) =>
        (!seenOnly || e.seen) &&
        (!personOnly || e.kind !== 'group') &&
        (!needle ||
          `${e.label} ${e.name} ${e.username ?? ''} ${e.chatId} telegram:${e.botId}:${e.chatId}`
            .toLowerCase()
            .includes(needle))
    )
    .map((entry) => ({
      entry,
      ref: formatTelegramChatRef(entry.botId, entry.chatId),
      exact: isExact(entry)
    }))
    .sort((a, b) => Number(b.exact) - Number(a.exact))
}

function resolveTarget(
  entries: readonly Dest[],
  rawRef: string | undefined
): { entry: Dest; dest: PostableTelegramRef } | Failure {
  const trimmed = rawRef?.trim()
  if (!trimmed) {
    return fail(
      'invalid_args',
      'Pass a Telegram ref, owner, @username, or name from `orca telegram find`. Nothing sent.'
    )
  }
  const lowered = trimmed.toLowerCase()
  const shown = inlineUntrusted(trimmed, 80)
  let entry: Dest | undefined
  let dest: PostableTelegramRef | undefined
  if (lowered === 'owner') {
    entry = entries
      .filter((e) => e.kind === 'owner')
      .reduce((a, b) => (b.lastSeenAt > a.lastSeenAt ? b : a))
  } else if (lowered.startsWith('telegram:')) {
    const parsed = parseTelegramRef(trimmed)
    if (!parsed || parsed.kind === 'workspace') {
      return fail(
        'invalid_args',
        `${shown} isn't a Telegram chat or message ref. Use a ref from \`orca telegram find\` or \`post\`. Nothing sent.`
      )
    }
    entry = entries.find((e) => e.botId === parsed.telegramBotId && e.chatId === parsed.chatId)
    dest = parsed
  } else {
    const numeric = CHAT_ID.test(trimmed)
    const exact = matchDestinations(entries, trimmed).filter(
      (m) => m.exact && (!numeric || String(m.entry.chatId) === trimmed)
    )
    if (exact.length > 1) {
      const list = exact
        .slice(0, 8)
        .map((m) => `  ${m.ref}  ${m.entry.label}`)
        .join('\n')
      return fail(
        'ambiguous',
        `"${shown}" matches more than one Telegram destination. Nothing sent. Choose one ref:\n${list}`
      )
    }
    entry = exact[0]?.entry
  }
  if (!entry) {
    return fail(
      'refused',
      `This bot may not post to ${shown} in Telegram: it isn't the owner, someone on its Who can ask list, or a group it has seen a message in. Nothing sent. Run \`orca telegram find\` to list reachable people and groups.`
    )
  }
  if (!entry.seen) {
    return fail(
      'refused',
      `${entry.label} can't be messaged yet: they must message this bot in Telegram first. Nothing sent.`
    )
  }
  return {
    entry,
    dest: dest ?? { kind: 'chat', telegramBotId: entry.botId, chatId: entry.chatId }
  }
}

export const telegramChatActions: LocalChatActions = {
  source: 'telegram',
  triggerRef: telegramTriggerRef,
  hearingNote: telegramHearingNote,
  async places(bot) {
    return botTelegramBots(bot).map((tb) => ({
      source: 'telegram',
      ref: formatTelegramWorkspaceRef(tb.telegramBotId),
      label: `@${tb.botUsername}`
    }))
  },
  async capabilities(bot, runtime) {
    const bots = botTelegramBots(bot)
    if (!bots.length) {
      return null
    }
    const base = { source: 'telegram' as const, tool: 'orca telegram', actsAs: 'bot' as const }
    if (!telegramConnectorOn()) {
      return {
        ...base,
        available: false,
        unavailableReason: 'Telegram is turned off on this host.'
      }
    }
    const host = await resolveTelegramHost(runtime)
    return {
      ...base,
      ...localLinksState(
        bots.map((link) => telegramLinkProblem(host, bot, link.telegramBotId)),
        'Telegram connection is starting, offline, or unclaimed.',
        [
          'read: --download only (no history)',
          'find lists owner, seen Who can ask people & groups with the owner'
        ]
      ),
      verbs: ['find', 'read', 'post']
    }
  },
  async act({ verb, ref, args }, context) {
    const host = abortedLocalAction(context.signal)
      ? null
      : await resolveTelegramHost(context.runtime)
    const aborted = abortedLocalAction(context.signal)
    if (aborted) {
      return aborted
    }
    if (verb === 'read') {
      return handleTelegramRead(host, ref, args, context)
    }
    if (!host || (verb !== 'find' && verb !== 'post')) {
      return !host
        ? fail('not_connected', 'Telegram is not running on this host. Nothing sent.')
        : fail('unsupported', `Telegram does not support \`${verb}\`. Nothing sent.`)
    }
    const links = activeLinks(host, context.bot, args.workspace)
    if (typeof links === 'string') {
      return fail('not_connected', verb === 'post' ? `${links} Nothing sent.` : links)
    }
    const people = listPeople(host, context.bot, links)
    const wanted = ref?.trim() ?? ''
    const parsed = parseTelegramRef(wanted)
    const chatId =
      parsed && 'chatId' in parsed
        ? parsed.chatId
        : verb === 'post' && CHAT_ID.test(wanted)
          ? Number(wanted)
          : undefined
    const aPerson =
      chatId === undefined
        ? /^(@|owner$|telegram:)/i.test(wanted) ||
          (verb === 'post' && matchDestinations(people, wanted, true).some((m) => m.exact))
        : chatId > 0
    const groups = await lookUpTelegramGroups(
      context.bot,
      aPerson ? [] : links.filter(({ botId }) => !parsed || botId === parsed.telegramBotId),
      host.stateStore.listGroupChats,
      chatId
    )
    const entries = groups.reduce<Dest[]>((all, { link, name, refusal, ...at }) => {
      const label = `${name} (Telegram group${link.tag ? ` · ${link.tag}` : ''})`
      return refusal || name === null
        ? all
        : [...all, { ...link, ...at, kind: 'group', name, label, seen: true, lastSeenAt: 0 }]
    }, people)
    if (verb === 'find') {
      const failed = groups.find((g) => g.refusal?.refusal === 'failed' || g.name === null)?.refusal
      const missing = failed ? ` Some groups are left out: ${failed.message}` : ''
      const matches = matchDestinations(entries, ref, true).map((m) => ({
        ref: m.ref,
        label: m.entry.label
      }))
      return { ok: true, result: { matches, note: FIND_NOTE + missing } }
    }
    const refusals = groups.flatMap(({ name, refusal }) =>
      refusal && (chatId !== undefined || (name ?? wanted).toLowerCase() === wanted.toLowerCase())
        ? [refusal]
        : []
    )
    // A group whose name Telegram didn't give may be the one meant, or share the name.
    if (chatId === undefined && refusals.some((r) => r.refusal !== 'no_permission')) {
      return fail(
        'failed',
        "Telegram didn't say what all of this bot's groups are called. Nothing sent. Try again, or pass a ref from `orca telegram find`."
      )
    }
    const resolved = resolveTarget(entries, ref)
    if ('ok' in resolved) {
      return (resolved.refusal === 'refused' && refusals[0]) || resolved
    }
    // The bot may have been disconnected or claimed anew while Telegram was asked.
    const { botId, client } = resolved.entry
    const owner = links.find((link) => link.client === client)?.ownerUserId
    if (host.getClient(botId) !== client || host.getCredential(botId)?.ownerUserId !== owner) {
      return fail(
        'not_connected',
        "This bot's Telegram connection changed. Nothing sent. Try again."
      )
    }
    return sendTelegramActionPost(host.stateStore, resolved.entry, resolved.dest, args, context)
  }
}
