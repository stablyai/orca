// LocalChatActions adapter for Telegram: places, capabilities, find, post, and attach.
import { botMembersFrom, botTelegramBots, type Bot } from '../../shared/bot-types'
import { mapSettledWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import type { ConnectorActionResponse } from '../../shared/connector-action-contract'
import { normalizeTelegramUsername } from '../../shared/connector-bot-telegram-contract'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { inlineUntrusted } from '../../shared/quoted-text-fence'
import { localGroupAllowed, localSenderRole } from '../local-connectors/sender-role'
import {
  abortedLocalAction,
  type LocalChatActionRuntime,
  type LocalChatActions,
  type LocalResultPlace,
  type LocalResultPlaces
} from '../local-connectors/chat-actions'
import { localLinksState } from '../local-connectors/local-links-state'
import { isPrivateTelegramChatId } from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramBotCredential } from './telegram-credential-store'
import { sendTelegramActionAttach } from './telegram-action-attach'
import { handleTelegramRead } from './telegram-action-read-download'
import {
  isGroupMember,
  isInGroup,
  telegramHearingNote,
  telegramTriggerRef
} from './telegram-message-triggers'
import { telegramConnectorOn } from './telegram-switch'
import {
  formatTelegramChatRef,
  formatTelegramWorkspaceRef,
  TELEGRAM_REPLY_GONE,
  mapTelegramActionError,
  parseTelegramRef,
  readTelegramRef,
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
  ownerUserId: string
  chatId: number
  kind: 'owner' | 'member' | 'group'
  name: string
  username?: string
  /** A group's name on Who can ask. */
  listedName?: string
  label: string
  seen: boolean
  lastSeenAt: number
}
type Failure = Extract<ConnectorActionResponse, { ok: false }>

const FIND_NOTE =
  'Telegram lists the owner, seen people on Who can ask, and groups it is in with its owner or that are on Who can ask, once it has seen a message there. Telegram does not let bots message anyone who has not messaged the bot first.'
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
        ownerUserId,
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

/** Groups the bot has seen a message in, by id: those on Who can ask first, then the newest. */
const knownGroups = (host: TelegramActionHost, bot: Bot, links: readonly Link[]): Dest[] =>
  links
    .flatMap(({ botId, client, ownerUserId, tag }) =>
      [...new Set(host.stateStore.listGroupChats(botId))].map((chatId): Dest => {
        const label = `${chatId} (Telegram group${tag ? ` · ${tag}` : ''})`
        const at = { botId, client, ownerUserId, chatId, label }
        const listed = botMembersFrom(bot.members, 'telegram').find(
          (m) => m.kind === 'group' && m.workspaceId === botId && m.id === String(chatId)
        )
        const listedName = listed && inlineUntrusted(listed.name, 64)
        return { ...at, kind: 'group', name: String(chatId), listedName, seen: true, lastSeenAt: 0 }
      })
    )
    .toSorted((a, b) => Number(isListed(bot, b)) - Number(isListed(bot, a)))

const isListed = (bot: Bot, { botId, name }: Dest): boolean =>
  localGroupAllowed(bot, 'telegram', botId, name)

/** The group under its title, or why nothing may be posted there. Throws when Telegram didn't say. */
async function checkGroup(bot: Bot, group: Dest, signal: AbortSignal): Promise<Dest | Failure> {
  const { client, chatId } = group
  const has = async (userId: string): Promise<boolean> => {
    try {
      return isInGroup(await client.getChatMember(chatId, Number(userId), signal))
    } catch (error) {
      if (/(member|user) not found|PARTICIPANT_ID_INVALID/.test(String(error))) {
        return false
      }
      throw error
    }
  }
  try {
    const { type, title } = await client.getChat(chatId, signal)
    if (type !== 'group' && type !== 'supergroup') {
      return fail('refused', 'That Telegram chat is not a group. Nothing sent.')
    }
    const name = inlineUntrusted(title ?? '', 64) || group.name
    // Telegram still names a group that removed the bot.
    if (!(await has(group.botId))) {
      return fail('no_permission', telegramGroupLeft(name))
    }
    // The owner chose a group on Who can ask themselves.
    return isListed(bot, group) || (await has(group.ownerUserId))
      ? { ...group, name, label: group.label.replace(group.name, () => name) }
      : fail(
          'no_permission',
          `This bot only posts to groups its owner is in, as anyone can add it to a group, and Telegram doesn't show the owner in ${name}. Nothing sent.`
        )
  } catch (error) {
    if (error instanceof TelegramApiError && error.migrateToChatId !== undefined) {
      return mapTelegramActionError(error, 'that group')
    }
    if (/chat not found|bot was kicked|not a member|chat was deleted/.test(String(error))) {
      return fail('no_permission', telegramGroupLeft('that Telegram group'))
    }
    throw error
  }
}

/** The first of these groups that take a post, and what kept Telegram from saying so of others. */
async function checkGroups(
  bot: Bot,
  known: readonly Dest[],
  signal: AbortSignal
): Promise<{ groups: Dest[]; errors: unknown[] }> {
  const checked = await mapSettledWithConcurrency(
    known.slice(0, MAX_GROUPS),
    LOOKUPS_AT_ONCE,
    (group) => checkGroup(bot, group, signal)
  )
  return {
    groups: checked.flatMap((each) =>
      each.status === 'fulfilled' && !('ok' in each.value) ? [each.value] : []
    ),
    errors: checked.flatMap((each) => (each.status === 'rejected' ? [each.reason] : []))
  }
}

function uncheckedGroup(error: unknown): Failure {
  const mapped = mapTelegramActionError(error, 'that Telegram group')
  return mapped.refusal === 'post_uncertain'
    ? fail('failed', "Telegram didn't answer. Nothing sent. Try again.")
    : mapped
}

function matchDestinations(entries: readonly Dest[], rawQuery?: string, seenOnly = false) {
  const q = (rawQuery ?? '').trim()
  const personOnly = q.startsWith('@')
  // Cleaned like the listed names, but never cut: the rest of a long name may tell two apart.
  const query = personOnly ? normalizeTelegramUsername(q) : inlineUntrusted(q, q.length)
  const searchWords = toSearchWords(query)
  // Not folded: an exact match decides who gets a post, and Ali and Alı are different people.
  const exactNeedle = query.toLowerCase()
  const isExact = (e: Dest) =>
    Boolean(exactNeedle) &&
    (e.username?.toLowerCase() === exactNeedle ||
      (!personOnly &&
        (e.name.toLowerCase() === exactNeedle ||
          e.listedName?.toLowerCase() === exactNeedle ||
          String(e.chatId) === exactNeedle)))
  return entries
    .filter((e) => {
      if ((seenOnly && !e.seen) || (personOnly && e.kind === 'group')) {
        return false
      }
      const text = foldSearchText(
        `${e.label} ${e.name} ${e.listedName ?? ''} ${e.username ?? ''} ${e.chatId} telegram:${e.botId}:${e.chatId}`
      )
      return searchWords.every((word) => includesComposedSearchText(text, word))
    })
    .map((entry) => ({
      entry,
      ref: formatTelegramChatRef(entry.botId, entry.chatId),
      exact: isExact(entry)
    }))
    .sort((a, b) => Number(b.exact) - Number(a.exact))
}

function resolveTarget(
  host: TelegramActionHost,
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
    const parsed = readTelegramRef(host, trimmed)
    if (!parsed || parsed.kind === 'workspace') {
      return fail(
        'invalid_args',
        `${shown} isn't a Telegram chat or message ref. Use a ref from \`orca telegram find\` or \`post\`. Nothing sent.`
      )
    }
    if (parsed.kind === 'left') {
      return fail('not_found', TELEGRAM_REPLY_GONE)
    }
    entry = entries.find((e) => e.botId === parsed.telegramBotId && e.chatId === parsed.chatId)
    dest = parsed
  } else {
    const numeric = /^-?[1-9]\d{0,15}$/.test(trimmed)
    const idNow = ({ botId }: Dest) => host.stateStore.chatIdNow(botId, Number(trimmed))
    // A bare id of before leads to the group as well.
    const known = numeric ? entries.find((e) => idNow(e) === e.chatId) : undefined
    const typed = known ? String(known.chatId) : trimmed
    const exact = matchDestinations(entries, typed).filter(
      (m) => m.exact && (!numeric || String(m.entry.chatId) === typed)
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
      `This bot may not post to ${shown} in Telegram: it isn't the owner, someone on its Who can ask list, or a group it has seen a message in. Nothing sent. For a group, run \`orca telegram find\` and pass its ref.`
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

/** A group by name or ref, checked as `post` checks it: the bot is in it, and its owner is or chose it. */
async function telegramResultPlace(
  runtime: LocalChatActionRuntime,
  savedBot: Bot,
  written: string
): Promise<LocalResultPlace> {
  const { value: ref } = await telegramTriggerRef(runtime, savedBot, 'place', written)
  const host = await resolveTelegramHost(runtime)
  const links = host ? activeLinks(host, savedBot) : 'Telegram is not running on this host.'
  if (!host || typeof links === 'string') {
    throw new Error(String(links))
  }
  const bot = host.stateStore.withGroupsNow(savedBot)
  const known = resolveTarget(host, knownGroups(host, bot, links), ref)
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
  const group = 'ok' in known ? known : await checkGroup(bot, known.entry, signal)
  if ('ok' in group) {
    throw new Error(group.message.replace(' Nothing sent.', ''))
  }
  const { chatId, client, label } = group
  // Telegram's user ids are the same in every connection.
  return { ref, label, hasPerson: ({ userId }) => isGroupMember(client, chatId, userId) }
}

/** Every group the bot has seen a message in, checked as one alone is. */
async function telegramResultPlaces(
  runtime: LocalChatActionRuntime,
  savedBot: Bot
): Promise<LocalResultPlaces> {
  const host = await resolveTelegramHost(runtime)
  const links = host ? activeLinks(host, savedBot) : ''
  if (!host || typeof links === 'string') {
    return { places: [], state: 'failed' }
  }
  const bot = host.stateStore.withGroupsNow(savedBot)
  const known = knownGroups(host, bot, links)
  const { groups, errors } = await checkGroups(bot, known, AbortSignal.timeout(LOOKUP_TIMEOUT_MS))
  return {
    places: groups.map(({ botId, chatId, name }) => ({
      ref: formatTelegramChatRef(botId, chatId),
      name,
      workspace: links.find((link) => link.botId === botId)?.tag || undefined
    })),
    state:
      errors.length > 0 || links.length < botTelegramBots(bot).length
        ? 'failed'
        : known.length > MAX_GROUPS
          ? 'more'
          : 'complete'
  }
}

export const telegramChatActions: LocalChatActions = {
  source: 'telegram',
  triggerRef: telegramTriggerRef,
  resultPlace: telegramResultPlace,
  resultPlaces: telegramResultPlaces,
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
      verbs: ['find', 'read', 'post', 'attach']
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
    if (!host || (verb !== 'find' && verb !== 'post' && verb !== 'attach')) {
      return !host
        ? fail('not_connected', 'Telegram is not running on this host. Nothing sent.')
        : fail('unsupported', `Telegram does not support \`${verb}\`. Nothing sent.`)
    }
    const bot = host.stateStore.withGroupsNow(context.bot)
    const links = activeLinks(host, bot, args.workspace)
    if (typeof links === 'string') {
      return fail('not_connected', verb === 'find' ? links : `${links} Nothing sent.`)
    }
    const people = listPeople(host, bot, links)
    const known = knownGroups(host, bot, links)
    const signal = AbortSignal.any([
      AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      ...(context.signal ? [context.signal] : [])
    ])
    if (verb === 'find') {
      const wanted = ref?.trim().startsWith('@') ? [] : known
      const { groups, errors } = await checkGroups(bot, wanted, signal)
      const stopped = abortedLocalAction(context.signal)
      if (stopped) {
        return stopped
      }
      const missed = errors.map((error) =>
        uncheckedGroup(error).message.replace(' Nothing sent.', '')
      )
      const missing = missed.length
        ? ` Some groups are left out: ${[...new Set(missed)].join(' ')}`
        : ''
      const matches = matchDestinations([...people, ...groups], ref, true).map((m) => ({
        ref: m.ref,
        label: m.entry.label
      }))
      return { ok: true, result: { matches, note: FIND_NOTE + missing } }
    }
    const resolved = resolveTarget(host, [...people, ...known], ref)
    if ('ok' in resolved) {
      return resolved
    }
    const { entry, dest } = resolved
    const target =
      entry.kind === 'group' ? await checkGroup(bot, entry, signal).catch(uncheckedGroup) : entry
    if ('ok' in target) {
      return abortedLocalAction(context.signal) ?? target
    }
    // The bot may have been disconnected or claimed anew while Telegram was asked.
    const { botId, client, ownerUserId } = target
    const connected = () =>
      host.getClient(botId) === client && host.getCredential(botId)?.ownerUserId === ownerUserId
    if (!connected()) {
      return fail(
        'not_connected',
        "This bot's Telegram connection changed. Nothing sent. Try again."
      )
    }
    const send = verb === 'attach' ? sendTelegramActionAttach : sendTelegramActionPost
    return send(host.stateStore, { ...target, connected }, dest, args, context)
  }
}
