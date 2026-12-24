// LocalChatActions adapter for Feishu / Lark: places, capabilities, find, and verb dispatch.
import { botLarkApps, botLarkServiceName, type Bot } from '../../shared/bot-types'
import type {
  BotConnectorWorkspace,
  LocalChatConnectorState
} from '../../shared/bots/bot-connectors-view'
import type { ConnectorActionResponse } from '../../shared/connector-action-contract'
import {
  linksAvailability,
  type LocalChatActionRuntime,
  type LocalChatActions
} from '../local-connectors/chat-actions'
import type { LarkAppRuntimeState } from './lark-host-service-types'
import { listLarkDirectory } from './lark-people-directory'
import { abortedLarkAction, resolveLarkHost, type LarkActionHost } from './lark-action-context'
import { handleLarkDelete, handleLarkEdit, handleLarkReact } from './lark-action-message-ops'
import { handleLarkRead } from './lark-action-reads'
import {
  formatLarkChatRef,
  formatLarkUserRef,
  formatLarkWorkspaceRef,
  parseLarkRef,
  type ParsedLarkRef
} from './lark-action-refs'
import { handleLarkAttach } from './lark-action-attach'
import { handleLarkPost } from './lark-action-writes'
import { larkConnectorOn } from './lark-switch'

type MatchCandidate = {
  ref: string
  label: string
  exact: boolean
  personName?: string
  /** Matched by name while its app's group list was cut short by a failed request. */
  groupNameUnsure?: true
}

function appDisplayName(app: { tenantName?: string; botName?: string; appId: string }): string {
  return app.tenantName || app.botName || app.appId
}

/** Why an app is dead, from the state its connector card shows; null while it works or reconnects. */
function appProblem(live: LarkAppRuntimeState | undefined): string | null {
  if (live?.wsState === 'failed') {
    const service = botLarkServiceName(live)
    return live.wsFailureReason === 'auth_error'
      ? `${service} rejected the saved credentials. Ask your owner to update them under Connectors → ${service}.`
      : (live.wsFailureDetail ?? `${service} is disconnected; Orca keeps retrying.`)
  }
  return live && live.wsState !== 'disconnected'
    ? null
    : 'Feishu / Lark connection is starting or offline.'
}

async function findLarkCandidates(
  host: LarkActionHost,
  bot: Bot,
  rawQuery: string,
  workspaceRef?: string
): Promise<
  { matches: MatchCandidate[]; incomplete: boolean; mayMissGroups: boolean } | { error: string }
> {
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
  let mayMissGroups = false
  for (const app of targetApps) {
    const suffix = multi ? ` (${appDisplayName(app)})` : ''
    const dir = await listLarkDirectory(host, app.appId, apps, query)
    if (!dir.complete) {
      incomplete = true
    }
    if (!personOnly) {
      mayMissGroups ||= !dir.groupsComplete
      for (const group of dir.groups ?? []) {
        const byId = group.chatId.toLowerCase() === needle
        matches.push({
          ref: formatLarkChatRef(app.appId, group.chatId),
          label: `${group.name} (Feishu group${suffix ? ` · ${appDisplayName(app)}` : ''})`,
          exact: byId || group.name.toLowerCase() === needle,
          ...(!byId && dir.groupsCutShort ? { groupNameUnsure: true as const } : {})
        })
      }
    }
    for (const person of dir.people) {
      if (person.app) {
        // Lark lets no bot DM another, so it is only ever tagged.
        matches.push({
          ref: formatLarkUserRef(app.appId, person.openId),
          label: `${person.name}${suffix} · another app's bot; tag it with <@${person.openId}>`,
          exact: false
        })
        continue
      }
      const byId = person.openId.toLowerCase() === needle
      matches.push({
        ref: formatLarkUserRef(app.appId, person.openId),
        label: `${person.name}${suffix} · post to it to DM them`,
        exact: byId || person.name.toLowerCase() === needle,
        ...(byId ? {} : { personName: person.name })
      })
    }
  }
  matches.sort((a, b) => Number(b.exact) - Number(a.exact))
  return { matches, incomplete, mayMissGroups }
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
    const { personName, groupNameUnsure } = exact[0]!
    // An unlisted group may own this name; an app that isn't connected is refused by the verb instead.
    if (dest && personName && found.mayMissGroups && host.getRestClient(dest.appId)) {
      return {
        refusal: {
          ok: false,
          refusal: 'ambiguous',
          message: `"${rawRef.trim()}" is a person, but Orca couldn't list all of this bot's Feishu / Lark groups, so a group may have that name too. Nothing sent. For the person, pass "@${personName}" or their ref; for a group, pass its ref:\n  ${exact[0]!.ref}  ${exact[0]!.label}`
        }
      }
    }
    if (dest && groupNameUnsure) {
      return {
        refusal: {
          ok: false,
          refusal: 'ambiguous',
          message: `Orca couldn't list all of this bot's Feishu / Lark groups, so another group may also be named "${rawRef.trim()}". Nothing sent. Try again, or pass the group's ref:\n  ${exact[0]!.ref}  ${exact[0]!.label}`
        }
      }
    }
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
  ): Promise<LocalChatConnectorState | null> {
    const apps = botLarkApps(bot)
    if (apps.length === 0) {
      return null
    }
    if (!larkConnectorOn()) {
      return {
        source: 'lark',
        tool: 'orca lark',
        actsAs: 'bot',
        available: false,
        unavailableReason: 'Feishu / Lark is turned off for this account.'
      }
    }
    const host = await resolveLarkHost(runtime)
    const states = host ? await host.listAppStates(bot.id).catch(() => []) : []
    const allGroupReadActive =
      states.length > 0 && states.every((s) => s.groupMsgStatus === 'active')
    return {
      source: 'lark',
      tool: 'orca lark',
      actsAs: 'bot',
      ...linksAvailability(apps.map((a) => appProblem(states.find((s) => s.appId === a.appId)))),
      verbs: ['find', 'read', 'post', 'attach', 'react', 'edit', 'delete'],
      restrictions: [
        'find lists groups & known people',
        'edit/delete own messages only',
        ...(!allGroupReadActive ? ['read: group read needs im:message.group_msg approval'] : [])
      ]
    }
  },

  async act({ verb, ref, args }, context): Promise<ConnectorActionResponse> {
    const aborted = abortedLarkAction(context.signal)
    if (aborted) {
      return aborted
    }
    const host = await resolveLarkHost(context.runtime)
    const abortedAfterHost = abortedLarkAction(context.signal)
    if (abortedAfterHost) {
      return abortedAfterHost
    }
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
    const abortedAfterTarget = abortedLarkAction(context.signal)
    if (abortedAfterTarget) {
      return abortedAfterTarget
    }
    if ('refusal' in target) {
      return target.refusal
    }
    switch (verb) {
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
      case 'check':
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
