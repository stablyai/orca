// LocalChatActions adapter for Feishu / Lark: places, capabilities, find, and verb dispatch.
import { botLarkApps, type Bot } from '../../shared/bot-types'
import type { BotConnectorWorkspace } from '../../shared/bots/bot-connectors-view'
import type { ConnectorActionResponse } from '../../shared/connector-action-contract'
import type {
  LocalChatActionRuntime,
  LocalChatActions,
  LocalChatCapabilitiesView
} from '../local-connectors/chat-actions'
import { listLarkCandidatePeople } from './lark-people-directory'
import { matchesLarkWakingRef, resolveLarkHost, type LarkActionHost } from './lark-action-context'
import { handleLarkDelete, handleLarkEdit, handleLarkReact } from './lark-action-message-ops'
import { handleLarkCheck, handleLarkRead } from './lark-action-reads'
import {
  formatLarkChatRef,
  formatLarkUserRef,
  formatLarkWorkspaceRef,
  parseLarkRef,
  type ParsedLarkRef
} from './lark-action-refs'
import { handleLarkAttach } from './lark-action-attach'
import { handleLarkPost } from './lark-action-writes'

type MatchCandidate = { ref: string; label: string; exact: boolean }

function appDisplayName(app: { tenantName?: string; botName?: string; appId: string }): string {
  return app.tenantName || app.botName || app.appId
}

async function findLarkCandidates(
  host: LarkActionHost,
  bot: Bot,
  rawQuery: string,
  workspaceRef?: string
): Promise<{ matches: MatchCandidate[]; incomplete: boolean } | { error: string }> {
  const apps = botLarkApps(bot)
  if (apps.length === 0) {
    return { error: 'This bot has no Feishu / Lark app connected.' }
  }
  let targetApps = apps
  if (workspaceRef) {
    const parsedWs = parseLarkRef(workspaceRef)
    if (!parsedWs || parsedWs.kind !== 'workspace') {
      return {
        error: 'Pass a Feishu / Lark workspace ref from `orca bot connectors` to --workspace.'
      }
    }
    targetApps = apps.filter((app) => app.appId === parsedWs.appId)
    if (targetApps.length === 0) {
      return { error: "That Feishu / Lark workspace isn't connected to this bot." }
    }
  }
  const trimmed = rawQuery.trim()
  const personOnly = trimmed.startsWith('@')
  const query = trimmed.replace(/^[@#]/, '').trim()
  const needle = query.toLowerCase()
  const multi = apps.length > 1
  const matches: MatchCandidate[] = []
  let incomplete = false
  for (const app of targetApps) {
    const suffix = multi ? ` (${appDisplayName(app)})` : ''
    const dir = await listLarkCandidatePeople(host, app.appId, query)
    if (!dir.complete) {
      incomplete = true
    }
    if (!personOnly) {
      for (const group of dir.groups ?? []) {
        const exact = group.name.toLowerCase() === needle || group.chatId.toLowerCase() === needle
        matches.push({
          ref: formatLarkChatRef(app.appId, group.chatId),
          label: `${group.name} (Feishu group${suffix ? ` · ${appDisplayName(app)}` : ''})`,
          exact
        })
      }
    }
    for (const person of dir.people) {
      const exact = person.name.toLowerCase() === needle || person.openId.toLowerCase() === needle
      matches.push({
        ref: formatLarkUserRef(app.appId, person.openId),
        label: `${person.name}${suffix} · post to it to DM them`,
        exact
      })
    }
  }
  matches.sort((a, b) => Number(b.exact) - Number(a.exact))
  return { matches, incomplete }
}

async function resolveTarget(
  host: LarkActionHost,
  bot: Bot,
  rawRef: string | undefined,
  workspaceRef?: string
): Promise<
  | { dest: ParsedLarkRef; label: string }
  | { refusal: Extract<ConnectorActionResponse, { ok: false }> }
> {
  if (!rawRef?.trim()) {
    return {
      refusal: {
        ok: false,
        refusal: 'invalid_args',
        message: 'Pass a Feishu / Lark ref or name from `orca lark find`. Nothing sent.'
      }
    }
  }
  const parsed = parseLarkRef(rawRef)
  if (parsed) {
    return { dest: parsed, label: rawRef.trim() }
  }
  const found = await findLarkCandidates(host, bot, rawRef, workspaceRef)
  if ('error' in found) {
    return {
      refusal: { ok: false, refusal: 'not_connected', message: `${found.error} Nothing sent.` }
    }
  }
  const exact = found.matches.filter((m) => m.exact)
  if (exact.length === 1) {
    const dest = parseLarkRef(exact[0]!.ref)
    if (dest) {
      return { dest, label: exact[0]!.label }
    }
  }
  if (found.matches.length === 0) {
    return {
      refusal: {
        ok: false,
        refusal: 'not_found',
        message: `Nothing in Feishu / Lark matches "${rawRef.trim()}". Nothing sent. Run \`orca lark find <name>\` to list groups and known people.`
      }
    }
  }
  const choices = found.matches
    .slice(0, 8)
    .map((m) => `  ${m.ref}  ${m.label}`)
    .join('\n')
  return {
    refusal: {
      ok: false,
      refusal: 'ambiguous',
      message: `"${rawRef.trim()}" matches more than one Feishu / Lark destination. Nothing sent. Choose one ref:\n${choices}`
    }
  }
}

export const larkChatActions: LocalChatActions = {
  source: 'lark',
  supportsWakingReact: true,

  async places(bot: Bot): Promise<BotConnectorWorkspace[]> {
    return botLarkApps(bot).map((app) => ({
      source: 'lark',
      ref: formatLarkWorkspaceRef(app.appId),
      label: appDisplayName(app)
    }))
  },

  async capabilities(
    bot: Bot,
    runtime: LocalChatActionRuntime
  ): Promise<LocalChatCapabilitiesView | null> {
    const apps = botLarkApps(bot)
    if (apps.length === 0) {
      return null
    }
    const host = await resolveLarkHost(runtime)
    const states = host ? await host.listAppStates(bot.id).catch(() => []) : []
    const hasClient = Boolean(host && apps.some((a) => host.getRestClient(a.appId) !== null))
    const allGroupReadActive =
      states.length > 0 && states.every((s) => s.groupMsgStatus === 'active')
    return {
      source: 'lark',
      command: 'lark',
      label: 'Feishu / Lark',
      available: hasClient,
      ...(!hasClient
        ? { unavailableReason: 'Feishu / Lark connection is starting or offline.' }
        : {}),
      verbs: {
        find: { status: 'yes' },
        check: { status: 'yes' },
        read: allGroupReadActive
          ? { status: 'yes' }
          : { status: 'partial', reason: 'group read needs im:message.group_msg approval' },
        post: { status: 'yes' },
        attach: { status: 'yes' },
        react: { status: 'yes' },
        edit: { status: 'yes' },
        delete: { status: 'yes' }
      },
      restrictions: ['find lists groups & known people', 'edit/delete own messages only']
    }
  },

  matchesWakingTarget(ref, wakingTarget) {
    return matchesLarkWakingRef(ref, wakingTarget)
  },

  async act({ verb, ref, args }, context): Promise<ConnectorActionResponse> {
    const host = await resolveLarkHost(context.runtime)
    if (!host) {
      return {
        ok: false,
        refusal: 'not_connected',
        message: 'Feishu / Lark is not running on this host. Nothing sent.'
      }
    }
    if (verb === 'find') {
      const found = await findLarkCandidates(host, context.bot, ref ?? '', args.workspace)
      if ('error' in found) {
        return { ok: false, refusal: 'not_connected', message: found.error }
      }
      const note = found.incomplete
        ? 'Feishu / Lark lists group chats the bot is in and known people (some groups or members could not be loaded).'
        : 'Feishu / Lark lists group chats the bot is in and known people; pass a person ref to post to DM them.'
      return {
        ok: true,
        result: { matches: found.matches.map(({ ref: r, label }) => ({ ref: r, label })), note }
      }
    }
    const target = await resolveTarget(host, context.bot, ref, args.workspace)
    if ('refusal' in target) {
      return target.refusal
    }
    switch (verb) {
      case 'check':
        return handleLarkCheck(host, target.dest, args, context)
      case 'read':
        return handleLarkRead(host, target.dest, target.label, args, context)
      case 'post':
        return handleLarkPost(host, target.dest, target.label, args, context)
      case 'attach':
        return handleLarkAttach(host, target.dest, target.label, args, context)
      case 'react':
        return handleLarkReact(host, target.dest, args, context)
      case 'edit':
        return handleLarkEdit(host, target.dest, args, context)
      case 'delete':
        return handleLarkDelete(host, target.dest, context)
      case 'set':
      case 'pin':
      case 'canvas':
      case 'list':
      case 'scheduled':
      case 'capabilities':
      case 'reply':
      case 'places':
        return {
          ok: false,
          refusal: 'unsupported',
          message: `Feishu / Lark does not support \`${verb}\`. Nothing sent.`
        }
    }
  }
}
