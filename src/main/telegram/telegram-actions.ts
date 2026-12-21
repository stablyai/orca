// LocalChatActions adapter for Telegram: places, capabilities, find, and post.
import { botMembersFrom, botTelegramBots, type Bot } from '../../shared/bot-types'
import type { ConnectorActionResponse } from '../../shared/connector-action-contract'
import { normalizeTelegramUsername } from '../../shared/connector-bot-telegram-contract'
import { inlineUntrusted } from '../../shared/quoted-text-fence'
import { localGroupAllowed, localSenderRole } from '../local-connectors/admission'
import { abortedLocalAction, type LocalChatActions } from '../local-connectors/chat-actions'
import { isPrivateTelegramChatId } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { telegramConnectorOn } from './telegram-switch'
import {
  formatTelegramChatRef,
  formatTelegramWorkspaceRef,
  parseTelegramRef,
  resolveTelegramActionHost,
  sendTelegramActionPost,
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
  'Telegram lists the owner and seen people or groups on Who can ask. Telegram does not let bots message anyone who has not messaged the bot first.'
const fail = (refusal: string, message: string): Failure => ({ ok: false, refusal, message })

function listDestinations(
  host: TelegramActionHost,
  bot: Bot,
  workspaceRef?: string
): Dest[] | string {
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
  const active = scoped.flatMap((tb) => {
    const cred = host.getCredential(tb.telegramBotId)
    const client = host.getClient(tb.telegramBotId)
    return cred && client && cred.botId === bot.id ? [{ tb, cred, client }] : []
  })
  if (!active.length) {
    return "This bot's Telegram connection isn't ready right now. Check Connectors → Telegram."
  }
  const out: Dest[] = []
  for (const { tb, cred, client } of active) {
    const { telegramBotId: botId, ownerUserId, ownerName, ownerUsername } = cred
    if (!ownerUserId || !isPrivateTelegramChatId(ownerUserId)) {
      continue
    }
    const people = new Map(host.stateStore.listPeople(botId).map((p) => [p.userId, p]))
    const groups = new Set(host.stateStore.listGroupChats(botId))
    const tag = links.length > 1 ? `@${tb.botUsername}` : ''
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
      if (m.workspaceId !== botId || seenIds.has(m.id)) {
        continue
      }
      if (m.kind === 'group') {
        const chatId = Number(m.id)
        if (
          !Number.isSafeInteger(chatId) ||
          chatId >= 0 ||
          !localGroupAllowed(bot, 'telegram', botId, m.id)
        ) {
          continue
        }
        seenIds.add(m.id)
        const name = inlineUntrusted(m.name || m.id, 64) || m.id
        out.push({
          botId,
          client,
          chatId,
          kind: 'group',
          name,
          label: `${name} (Telegram group${tag ? ` · ${tag}` : ''})`,
          seen: groups.has(chatId),
          lastSeenAt: 0
        })
      } else if (
        isPrivateTelegramChatId(m.id) &&
        localSenderRole(bot, 'telegram', botId, ownerUserId, m.id)
      ) {
        seenIds.add(m.id)
        addPerson('member', m.id, m.name)
      }
    }
  }
  return out.length
    ? out
    : "No one has claimed this bot in Telegram yet, so it can't write to anyone. Ask your owner to finish connecting it under Connectors → Telegram."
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
        `${shown} isn't a Telegram chat, topic, or message ref. Use a ref from \`orca telegram find\` or \`post\`. Nothing sent.`
      )
    }
    entry = entries.find((e) => e.botId === parsed.telegramBotId && e.chatId === parsed.chatId)
    dest = parsed
  } else {
    const numeric = /^-?[1-9]\d{0,15}$/.test(trimmed)
    const handle = trimmed.startsWith('@')
      ? normalizeTelegramUsername(trimmed).toLowerCase()
      : undefined
    const found = entries.filter((e) =>
      numeric
        ? String(e.chatId) === trimmed
        : handle
          ? e.kind !== 'group' && e.username?.toLowerCase() === handle
          : e.name.toLowerCase() === lowered
    )
    if (found.length > 1) {
      const list = found
        .slice(0, 8)
        .map((e) => `  ${formatTelegramChatRef(e.botId, e.chatId)}  ${e.label}`)
        .join('\n')
      return fail(
        'ambiguous',
        `"${shown}" matches more than one Telegram destination. Nothing sent. Choose one ref:\n${list}`
      )
    }
    entry = found[0]
  }
  if (!entry) {
    return fail(
      'refused',
      `This bot may not post to ${shown} in Telegram: it isn't the owner or on its Who can ask list. Nothing sent. Run \`orca telegram find\` to list reachable people and chats.`
    )
  }
  if (!entry.seen) {
    return fail(
      'refused',
      entry.kind === 'group'
        ? `${entry.label} isn't reachable yet: add this bot and send a message in that group first. Nothing sent.`
        : `${entry.label} can't be messaged yet: they must message this bot in Telegram first. Nothing sent.`
    )
  }
  return {
    entry,
    dest: dest ?? { kind: 'chat', telegramBotId: entry.botId, chatId: entry.chatId }
  }
}

export const telegramChatActions: LocalChatActions = {
  source: 'telegram',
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
    const host = await resolveTelegramActionHost(runtime)
    const available = Boolean(
      host &&
      bots.some(({ telegramBotId: id }) => {
        const c = host.getCredential(id)
        return host.getClient(id) !== null && c?.botId === bot.id && Boolean(c.ownerUserId)
      })
    )
    return {
      ...base,
      available,
      ...(!available
        ? { unavailableReason: 'Telegram connection is starting, offline, or unclaimed.' }
        : {}),
      verbs: ['find', 'post'],
      restrictions: ['no history', 'find lists owner & seen Who can ask']
    }
  },
  async act({ verb, ref, args }, context) {
    const host = abortedLocalAction(context.signal)
      ? null
      : await resolveTelegramActionHost(context.runtime)
    const aborted = abortedLocalAction(context.signal)
    if (aborted) {
      return aborted
    }
    if (!host) {
      return fail('not_connected', 'Telegram is not running on this host. Nothing sent.')
    }
    if (verb !== 'find' && verb !== 'post') {
      return fail('unsupported', `Telegram does not support \`${verb}\`. Nothing sent.`)
    }
    const listed = listDestinations(host, context.bot, args.workspace)
    if (typeof listed === 'string') {
      return fail('not_connected', verb === 'post' ? `${listed} Nothing sent.` : listed)
    }
    if (verb === 'find') {
      const q = (ref ?? '').trim()
      const needle = q.replace(/^@/, '').trim().toLowerCase()
      const matches = listed
        .filter((e) => e.seen && (!q.startsWith('@') || e.kind !== 'group'))
        .map((e) => ({
          ref: formatTelegramChatRef(e.botId, e.chatId),
          label: e.label,
          exact:
            Boolean(needle) &&
            [e.name.toLowerCase(), e.username?.toLowerCase(), String(e.chatId)].includes(needle),
          ok:
            !needle ||
            `${e.label} ${e.name} ${e.username ?? ''} ${e.chatId} telegram:${e.botId}:${e.chatId}`
              .toLowerCase()
              .includes(needle)
        }))
        .filter((m) => m.ok)
        .sort((a, b) => Number(b.exact) - Number(a.exact))
        .map(({ ref: matchRef, label }) => ({ ref: matchRef, label }))
      return { ok: true, result: { matches, note: FIND_NOTE } }
    }
    const resolved = resolveTarget(listed, ref)
    return 'ok' in resolved
      ? resolved
      : sendTelegramActionPost(host.stateStore, resolved.entry, resolved.dest, args, context)
  }
}
