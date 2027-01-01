// LocalChatActions adapter for Feishu / Lark: places, capabilities, find, and verb dispatch.
import { botLarkApps, type Bot } from '#shared/bot-types'
import type {
  BotConnectorWorkspace,
  LocalChatConnectorState
} from '#shared/bots/connectors/bot-connectors-view'
import type { ConnectorActionResponse } from '#shared/connector-action-contract'
import type { LocalChatActionRuntime, LocalChatActions } from '../local-connectors/chat-actions'
import { localLinksState } from '../local-connectors/local-links-state'
import { larkProblem } from './lark-app-runtime-states'
import { abortedLarkAction, resolveLarkHost } from './lark-action-context'
import {
  handleLarkDelete,
  handleLarkEdit,
  handleLarkPin,
  handleLarkReact
} from './lark-action-message-ops'
import { handleLarkRead } from './lark-action-reads'
import { formatLarkWorkspaceRef } from './lark-action-refs'
import { appDisplayName, findLarkCandidates, resolveLarkTarget } from './lark-action-target'
import { handleLarkAttach } from './lark-action-attach'
import { handleLarkPost } from './lark-action-writes'
import { larkTriggerRef } from './lark-message-triggers'
import { larkResultPlace, larkResultPlaces } from './lark-result-place'
import { larkConnectorOn } from './lark-switch'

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
      verbs: ['find', 'read', 'post', 'attach', 'react', 'pin', 'edit', 'delete'],
      ...localLinksState(
        apps.map(({ appId }) =>
          larkProblem(
            states.find((s) => s.appId === appId),
            Boolean(host?.getRestClient(appId))
          )
        ),
        'Feishu / Lark connection is starting or offline.',
        [
          'find lists groups & known people',
          'edit/delete own messages only',
          ...(!allGroupReadActive ? ['read: group read needs im:message.group_msg approval'] : [])
        ]
      )
    }
  },

  triggerRef: larkTriggerRef,
  resultPlace: larkResultPlace,
  resultPlaces: larkResultPlaces,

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
    const target = await resolveLarkTarget(host, context.bot, ref, { workspaceRef: args.workspace })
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
      case 'pin':
        return handleLarkPin(host, target.dest, args, context)
      case 'edit':
        return handleLarkEdit(host, target.dest, args, context)
      case 'delete':
        return handleLarkDelete(host, target.dest, context)
      case 'check':
      case 'set':
      case 'canvas':
      case 'list':
      case 'scheduled':
      case 'tools':
      case 'call':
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
