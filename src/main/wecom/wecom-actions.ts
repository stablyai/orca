// LocalChatActions adapter for `orca wecom find / post / attach` and office `tools / call`.
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { botMembersFrom, botWeComBots, type Bot } from '#shared/bot-types'
import { foldSearchText } from '#shared/locale-lowercase-index'
import { inlineUntrusted } from '#shared/quoted-text-fence'
import { localGroupAllowed, localSenderRole } from '../local-connectors/sender-role'
import {
  abortedLocalAction,
  resolveLocalActionHost,
  USE_REPLY_REFUSAL,
  type LocalActionContext,
  type LocalChatActions,
  type LocalChatActionRuntime,
  type LocalResultPlaces
} from '../local-connectors/chat-actions'
import { prepareLocalOutboundFile } from '../local-connectors/outbound-files'
import { wecomFileFailure } from './wecom-outbound-files'
import { errorMessage } from '#shared/errors/error-message'
import {
  parseWeComPlaceRef,
  wecomConversationExternalId,
  wecomPlaceRef
} from '#shared/connectors/wecom-addressing'
import { handleWeComOfficeAct, isWeComOfficeVerb } from './wecom-office-actions'
import { activeWeComLinks, wecomOfficeOwnerRefusal } from './wecom-office-access'
import { wecomCapabilities, wecomResultPlace } from './wecom-capabilities'
import type { Dest, Failure, Link, WeComActionHost } from './wecom-action-types'

const FIND_NOTE =
  'WeCom lists the paired owner, people on Who can ask, and groups on Who can ask that the bot has seen. WeCom Smart Bots only message people and groups after they have messaged the bot.'

const fail = (refusal: string, message: string): Failure => ({ ok: false, refusal, message })

const isWeComActionHost = (value: unknown): value is WeComActionHost => {
  if (!value || typeof value !== 'object' || !('getCredential' in value) || !('bridge' in value)) {
    return false
  }
  const bridge: unknown = value.bridge
  return (
    typeof value.getCredential === 'function' &&
    Boolean(
      bridge &&
      typeof bridge === 'object' &&
      'sendFiles' in bridge &&
      typeof bridge.sendFiles === 'function'
    )
  )
}

const resolveWeComHost = (runtime: LocalChatActionRuntime): Promise<WeComActionHost | null> =>
  resolveLocalActionHost<WeComActionHost>(
    runtime.parts.bots.wecomHost,
    runtime.parts.bots.wecomHostLifecycle,
    isWeComActionHost
  )

const workspaceRefOf = (botWid: string): string => `wecom:${encodeURIComponent(botWid)}:workspace`

function listDestinations(bot: Bot, links: readonly Link[]): Dest[] {
  const out: Dest[] = []
  const seenGroups = new Set<string>()
  for (const { botWid, ownerUserId, cred, label } of links) {
    const tag = links.length > 1 ? ` · ${label}` : ''
    const push = (
      chatId: string,
      kind: 'dm' | 'group',
      name: string,
      isOwner: boolean,
      lastSeenAt: number
    ) => {
      const cleanName = inlineUntrusted(name, 64) || chatId
      const text =
        kind === 'group'
          ? `${cleanName} (WeCom group${tag})`
          : `${cleanName}${isOwner ? ` (owner${tag ? ` · ${label}` : ''})` : tag ? ` (${label})` : ''}`
      out.push({
        botWid,
        chatId,
        kind,
        ref: wecomPlaceRef({ botWid, chatId, kind }),
        externalId: wecomConversationExternalId({ botWid, chatId, kind }),
        label: text,
        isOwner,
        lastSeenAt
      })
    }
    const seenUsers = new Map<string, string>()
    for (const m of botMembersFrom(bot.members, 'wecom')) {
      if (m.workspaceId === botWid && m.kind !== 'group') {
        seenUsers.set(m.id, m.name)
      }
    }
    push(ownerUserId, 'dm', cred.ownerName || ownerUserId, true, 0)
    for (const [id, name] of seenUsers) {
      if (id !== ownerUserId) {
        push(id, 'dm', name || id, false, 0)
      }
    }
    for (const m of botMembersFrom(bot.members, 'wecom')) {
      if (m.kind === 'group' && m.workspaceId === botWid) {
        seenGroups.add(`${botWid}\0${m.id}`)
        push(m.id, 'group', m.name || m.id, false, 0)
      }
    }
  }
  return out
}

function matchDestinations(entries: readonly Dest[], query: string | undefined) {
  const q = (query ?? '').trim()
  const needle = foldSearchText(q)
  return entries
    .filter((e) => !needle || foldSearchText(`${e.label} ${e.chatId} ${e.ref}`).includes(needle))
    .map((entry) => ({
      entry,
      exact:
        Boolean(needle) &&
        (entry.chatId.toLowerCase() === q.toLowerCase() || entry.label.toLowerCase() === needle)
    }))
    .toSorted((a, b) => Number(b.exact) - Number(a.exact))
}

async function resolveTarget(
  links: readonly Link[],
  rawRef: string | undefined,
  entries: readonly Dest[]
): Promise<{ entry: Dest } | Failure> {
  const trimmed = rawRef?.trim()
  if (!trimmed) {
    return fail(
      'invalid_args',
      'Pass owner, a WeCom ref, or a name/userid from `orca wecom find`. Nothing sent.'
    )
  }
  const lowered = trimmed.toLowerCase()
  if (lowered === 'owner') {
    const owners = links.flatMap((l) =>
      entries.filter((e) => e.botWid === l.botWid && e.chatId === l.ownerUserId && e.kind === 'dm')
    )
    const best = owners[0]
    return best
      ? { entry: best }
      : fail('refused', 'No owner DM is available for this WeCom connection. Nothing sent.')
  }
  if (trimmed.startsWith('wecom:')) {
    const parsed = parseWeComPlaceRef(trimmed)
    if (!parsed) {
      return fail(
        'invalid_args',
        `${inlineUntrusted(trimmed, 80)} isn't a WeCom chat ref. Nothing sent.`
      )
    }
    if (!links.some((l) => l.botWid === parsed.botWid)) {
      return fail(
        'wrong_source',
        'That WeCom chat ref belongs to a different WeCom connection. Nothing sent.'
      )
    }
    const known = entries.find(
      (e) => e.botWid === parsed.botWid && e.chatId === parsed.chatId && e.kind === parsed.kind
    )
    if (known) {
      return { entry: known }
    }
    const link = links.find((l) => l.botWid === parsed.botWid)!
    return {
      entry: {
        botWid: parsed.botWid,
        chatId: parsed.chatId,
        kind: parsed.kind,
        ref: wecomPlaceRef(parsed),
        externalId: wecomConversationExternalId(parsed),
        label:
          parsed.kind === 'dm'
            ? `${parsed.chatId} (DM · ${link.label})`
            : `${parsed.chatId} (WeCom group)`,
        isOwner: parsed.kind === 'dm' && parsed.chatId === link.ownerUserId,
        lastSeenAt: 0
      }
    }
  }
  const exact = matchDestinations(entries, trimmed).filter((m) => m.exact)
  const candidates = exact.length > 0 ? exact : matchDestinations(entries, trimmed).slice(0, 2)
  if (candidates.length > 1) {
    return fail(
      'ambiguous',
      `"${inlineUntrusted(trimmed, 80)}" matches more than one WeCom destination. Nothing sent. Choose one ref:\n${candidates
        .slice(0, 8)
        .map((m) => `  ${m.entry.ref}  ${m.entry.label}`)
        .join('\n')}`
    )
  }
  return candidates[0]
    ? { entry: candidates[0].entry }
    : fail(
        'refused',
        `This bot may not post to ${inlineUntrusted(trimmed, 80)} on WeCom: it isn't the owner or on Who can ask. Nothing sent. Run \`orca wecom find\` to list allowed places.`
      )
}

function targetAllowed(bot: Bot, ownerUserId: string, entry: Dest): boolean {
  if (entry.kind === 'dm') {
    if (entry.chatId === ownerUserId) {
      return true
    }
    return localSenderRole(bot, 'wecom', entry.botWid, ownerUserId, entry.chatId) !== null
  }
  return localGroupAllowed(bot, 'wecom', entry.botWid, entry.chatId)
}

const isWakingConversation = (entry: Dest, context: LocalActionContext): boolean =>
  context.wakingTarget?.key.source === 'wecom' &&
  context.wakingTarget.key.externalId === entry.externalId

function mapSendErrorMessage(error: unknown): Failure {
  return fail(
    'post_uncertain',
    `WeCom didn't finish sending the message (${String(error)}). Check the chat before trying again.`
  )
}

async function runWeComChatVerb(
  verb: string,
  ref: string | undefined,
  args: {
    workspace?: string
    text?: string
    filePath?: string
    postId?: string
    upload?: { name?: string }
  },
  host: WeComActionHost,
  links: Link[],
  context: LocalActionContext
): Promise<Awaited<ReturnType<LocalChatActions['act']>>> {
  if (verb === 'find') {
    const matches = matchDestinations(listDestinations(context.bot, links), ref).map((m) => ({
      ref: m.entry.ref,
      label: m.entry.label
    }))
    return { ok: true, result: { matches, note: FIND_NOTE } }
  }

  const entries = listDestinations(context.bot, links)
  const resolved = await resolveTarget(links, ref, entries)
  if ('ok' in resolved) {
    return resolved
  }
  const { entry } = resolved
  const link = links.find((l) => l.botWid === entry.botWid)
  if (!link) {
    return fail('not_connected', "This WeCom connection isn't ready. Nothing sent.")
  }
  if (!targetAllowed(context.bot, link.ownerUserId, entry)) {
    return fail(
      'no_permission',
      `This bot may only post to its owner, people on Who can ask, or groups on Who can ask. Nothing sent.`
    )
  }

  if (verb === 'post') {
    return runWeComPostVerb(host, entry, args.text, context)
  }
  return runWeComAttachVerb(host, entry, args, context)
}

async function runWeComPostVerb(
  host: WeComActionHost,
  entry: Dest,
  textArg: string | undefined,
  context: LocalActionContext
) {
  if (isWakingConversation(entry, context)) {
    return { ok: false as const, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
  }
  const text = textArg?.trim()
  if (!text) {
    return fail('invalid_args', 'Pass message text to post. Nothing sent.')
  }
  const again = abortedLocalAction(context.signal)
  if (again) {
    return again
  }
  try {
    const outcome = await postWeComText(host, entry.externalId, text)
    if (outcome === 'not_sent') {
      return fail('not_connected', 'WeCom is not connected right now. Nothing sent.')
    }
    if (outcome === 'uncertain') {
      return fail(
        'post_uncertain',
        "WeCom didn't confirm delivery of the whole message. Check the chat before trying again."
      )
    }
    return { ok: true as const, result: { target: { ref: entry.ref, label: entry.label } } }
  } catch (error) {
    return mapSendErrorMessage(error)
  }
}

async function postWeComText(
  host: WeComActionHost,
  externalId: string,
  text: string
): Promise<'sent' | 'not_sent' | 'uncertain'> {
  if (host.postMarkdownResult) {
    return host.postMarkdownResult(externalId, text)
  }
  if (!host.postMarkdown) {
    return 'not_sent'
  }
  // Conservative: a boolean false after attempting a send cannot prove nothing reached the chat.
  return (await host.postMarkdown(externalId, text)) ? 'sent' : 'uncertain'
}

async function runWeComAttachVerb(
  host: WeComActionHost,
  entry: Dest,
  args: { text?: string; filePath?: string; postId?: string; upload?: { name?: string } },
  context: LocalActionContext
) {
  if (isWakingConversation(entry, context)) {
    return { ok: false as const, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
  }
  if (!args.filePath) {
    return fail('invalid_args', 'Pass --file <path> to attach. Nothing sent.')
  }
  const fileName = args.upload?.name ?? basename(args.filePath)
  const prepared = await prepareLocalOutboundFile('wecom', { path: args.filePath, name: fileName })
  if (!prepared.ok) {
    return {
      ok: false as const,
      refusal: prepared.refusal,
      message: `${prepared.message} Nothing sent.`
    }
  }
  const stopped = abortedLocalAction(context.signal)
  if (stopped) {
    return stopped
  }
  let captionPosted = false
  if (args.text?.trim()) {
    const captionOutcome = await postWeComText(host, entry.externalId, args.text.trim())
    if (captionOutcome === 'not_sent') {
      return fail('not_connected', 'WeCom is not connected right now. Nothing sent.')
    }
    if (captionOutcome === 'uncertain') {
      return fail(
        'post_uncertain',
        "WeCom didn't confirm delivery of the caption, so the file was not sent. Check the chat before trying again."
      )
    }
    captionPosted = true
  }
  const abortedAfterCaption = abortedLocalAction(
    context.signal,
    'The caption was already posted, but the file was cancelled and not sent.'
  )
  if (abortedAfterCaption) {
    return abortedAfterCaption
  }
  try {
    const res = await host.bridge.sendFiles(entry.externalId, args.postId ?? randomUUID(), [
      prepared.item
    ])
    if (res.failed || res.sent === 0) {
      return wecomFileFailure(res.failed, res.sent, res.failedDetail, captionPosted)
    }
    return { ok: true as const, result: { target: { ref: entry.ref, label: entry.label } } }
  } catch (error) {
    if (captionPosted) {
      return fail('post_uncertain', `文字说明已发出，但文件未能发送（${errorMessage(error)}）`)
    }
    return mapSendErrorMessage(error)
  }
}

export const wecomChatActions: LocalChatActions = {
  source: 'wecom',
  async places(bot, runtime) {
    const host = await resolveWeComHost(runtime)
    return botWeComBots(bot).map((link) => {
      const seen = host?.listSeenGroupRefs?.(link.wecomBotId) ?? []
      const places = seen.map(({ ref, label }) => ({ ref, label }))
      for (const m of botMembersFrom(bot.members, 'wecom')) {
        if (
          m.kind === 'group' &&
          m.workspaceId === link.wecomBotId &&
          !places.some(
            (p) => p.ref === wecomPlaceRef({ botWid: link.wecomBotId, chatId: m.id, kind: 'group' })
          )
        ) {
          places.push({
            ref: wecomPlaceRef({ botWid: link.wecomBotId, chatId: m.id, kind: 'group' }),
            label: `${inlineUntrusted(m.name || m.id, 64)} (WeCom group)`
          })
        }
      }
      return {
        source: 'wecom',
        ref: workspaceRefOf(link.wecomBotId),
        label: link.botName || link.wecomBotId,
        places
      }
    })
  },

  async capabilities(bot, runtime) {
    return wecomCapabilities(bot, await resolveWeComHost(runtime))
  },

  async resultPlace(runtime, bot, written) {
    return wecomResultPlace(runtime, bot, written, resolveWeComHost)
  },

  async resultPlaces(runtime, bot): Promise<LocalResultPlaces> {
    const host = await resolveWeComHost(runtime)
    if (!host) {
      return { places: [], state: 'failed' }
    }
    const places: LocalResultPlaces['places'] = []
    for (const link of botWeComBots(bot)) {
      const seen = new Set<string>()
      for (const g of host.listSeenGroupRefs?.(link.wecomBotId) ?? []) {
        const m = /^wecom:[^:]*:group:(.+)$/.exec(g.ref)
        if (m && localGroupAllowed(bot, 'wecom', link.wecomBotId, m[1])) {
          const ref = wecomPlaceRef({ botWid: link.wecomBotId, chatId: m[1], kind: 'group' })
          seen.add(ref)
          places.push({
            ref,
            name: g.label,
            workspace: link.botName || link.wecomBotId
          })
        }
      }
      for (const m of botMembersFrom(bot.members, 'wecom')) {
        if (m.kind === 'group' && m.workspaceId === link.wecomBotId) {
          const ref = wecomPlaceRef({ botWid: link.wecomBotId, chatId: m.id, kind: 'group' })
          if (!seen.has(ref)) {
            places.push({
              ref,
              name: m.name || m.id,
              workspace: link.botName || link.wecomBotId
            })
          }
        }
      }
    }
    return { places, state: 'complete' }
  },

  async act({ verb, ref, args }, context) {
    const aborted = abortedLocalAction(context.signal)
    if (aborted) {
      return aborted
    }
    if (verb !== 'find' && verb !== 'post' && verb !== 'attach' && !isWeComOfficeVerb(verb)) {
      return fail('unsupported', `WeCom does not support \`${verb}\`. Nothing sent.`)
    }
    const host = await resolveWeComHost(context.runtime)
    if (!host) {
      return fail('not_connected', 'WeCom is not running on this host. Nothing sent.')
    }
    if (isWeComOfficeVerb(verb)) {
      // Office verbs use the bot's admin-granted scopes: refuse non-owner/unknown turns before discovery.
      const ownerRefusal = await wecomOfficeOwnerRefusal(context)
      if (ownerRefusal) {
        return ownerRefusal
      }
    }
    const links = await activeWeComLinks(host, context.bot, args.workspace)
    if (!Array.isArray(links)) {
      return links
    }
    if (isWeComOfficeVerb(verb)) {
      // Non-chat office verbs (calendar/todo/mail/docs) never target a chat thread, so waking-thread guard does not apply.
      const response = await handleWeComOfficeAct(
        { verb, ...(ref !== undefined ? { ref } : {}), args },
        {
          links: links.map((l) => ({ botWid: l.botWid, label: l.label, secret: l.cred.secret })),
          readIsFor: context.readIsFor,
          ...(context.signal ? { signal: context.signal } : {})
        }
      )
      return response ?? fail('unsupported', `WeCom does not support \`${verb}\`. Nothing sent.`)
    }
    return runWeComChatVerb(verb, ref, args, host, links, context)
  }
}
