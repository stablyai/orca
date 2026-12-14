import type {
  PluginViewConfirmResult,
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { openBotHomeTabById, refreshBotHost } from '@/lib/bot-catalog'
import {
  readBotHostIds,
  readBotHostListed,
  readBotHostState,
  readHostBots
} from '@/lib/bot-catalog-snapshot'
import {
  canonicalExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isSharedBotPlaceholder } from '@/lib/shared-bot-placeholder'

/** A plugin worker's `bot.open`, run in this window. */

const fail = (requestId: string, code: string, message: string): PluginViewReply => ({
  requestId,
  ok: false,
  code,
  message
})

/** What the request knows and can be asked: main's confirmation, and the window's own clock. */
export type BotHomeRequestOptions = {
  confirmRequest?: (requestId: string) => Promise<PluginViewConfirmResult>
  now?: () => number
}

/** `bot.open`: a bot's Home/chat, as a sidebar click opens it. Without `hostId`, every listed bot
 *  host is searched, and two hosts with the id are refused rather than one picked. */
export async function openBotHomeFromRequest(
  request: Extract<PluginViewRequest, { kind: 'open-bot' }>,
  options?: BotHomeRequestOptions
): Promise<PluginViewReply> {
  const { requestId, botId } = request
  const now = options?.now ?? Date.now
  const deadlineAt = request.timeoutMs === undefined ? undefined : now() + request.timeoutMs
  const expired = (): boolean => deadlineAt !== undefined && now() >= deadlineAt
  // Main stops waiting at its own deadline, and the plugin may lose approval while the window works.
  const stillActive = async (): Promise<PluginViewConfirmResult> => {
    if (expired()) {
      return { active: false, reason: 'expired' }
    }
    if (!options?.confirmRequest) {
      return { active: true }
    }
    try {
      const confirmed = await options.confirmRequest(requestId)
      if (!confirmed.active) {
        return { active: false, reason: confirmed.reason ?? 'expired' }
      }
    } catch {
      return { active: false, reason: 'expired' }
    }
    return expired() ? { active: false, reason: 'expired' } : { active: true }
  }
  const inactive = (result: PluginViewConfirmResult): PluginViewReply =>
    fail(
      requestId,
      'action_unavailable',
      result.reason === 'revoked'
        ? `The plugin is no longer enabled, so bot ${botId} was not opened.`
        : `The request to open bot ${botId} expired before the bot was ready.`
    )
  const hostId = request.hostId === undefined ? undefined : canonicalExecutionHostId(request.hostId)
  if (hostId === null) {
    return fail(requestId, 'host_not_found', `No host is named ${request.hostId}.`)
  }
  const listedHosts = readBotHostIds()
  if (hostId !== undefined && !listedHosts.includes(hostId)) {
    return fail(requestId, 'host_not_found', `No connected host is named ${hostId}.`)
  }
  const currentHosts = (): readonly ExecutionHostId[] =>
    hostId === undefined ? readBotHostIds() : [hostId]
  const resolveTarget = (
    hosts: readonly ExecutionHostId[]
  ): { target: ExecutionHostId } | { reply: PluginViewReply } => {
    if (hostId !== undefined) {
      return { target: hostId }
    }
    const unreadable = hosts.filter(
      (host) => readBotHostState(host) === 'live' && !readBotHostListed(host)
    )
    if (unreadable.length > 0) {
      return {
        reply: fail(
          requestId,
          'action_failed',
          `Orca could not read the bot list on ${unreadable.join(', ')}; pass hostId to pick one host.`
        )
      }
    }
    const matches = hosts.filter((host) => readHostBots(host).some((bot) => bot.id === botId))
    if (matches.length > 1) {
      return {
        reply: fail(
          requestId,
          'ambiguous_bot',
          `Two hosts have bot ${botId}; pass hostId to pick one.`
        )
      }
    }
    const target = matches[0]
    if (!target) {
      return {
        reply: fail(requestId, 'bot_not_found', `No bot ${botId} is listed on a connected host.`)
      }
    }
    return { target }
  }
  if (hostId === undefined) {
    // A listed live host whose list has not landed yet can hide a second host with this id, which
    // would make a lone local match wrong: read those catalogs before deciding.
    const unread = listedHosts.filter(
      (host) => readBotHostState(host) === 'live' && !readBotHostListed(host)
    )
    if (unread.length > 0) {
      // Why the catch: a read that loses the deadline may still answer later, and must not go unhandled.
      const reads = Promise.all(unread.map((host) => refreshBotHost(host))).then(
        () => 'read' as const,
        () => 'failed' as const
      )
      const remaining = deadlineAt === undefined ? undefined : Math.max(deadlineAt - now(), 0)
      if (remaining === undefined) {
        await reads
      } else {
        let timer: ReturnType<typeof setTimeout> | undefined
        const deadline = new Promise<'expired'>((resolve) => {
          timer = setTimeout(() => resolve('expired'), remaining)
          timer.unref?.()
        })
        const outcome = await Promise.race([reads, deadline])
        if (timer !== undefined) {
          clearTimeout(timer)
        }
        // Why: never open from catalogs that may still be landing; main no longer waits for this.
        if (outcome === 'expired') {
          return inactive({ active: false, reason: 'expired' })
        }
      }
    }
  }
  const resolved = resolveTarget(currentHosts())
  if ('reply' in resolved) {
    return resolved.reply
  }
  let target = resolved.target
  const beforeOpen = await stillActive()
  if (!beforeOpen.active) {
    return inactive(beforeOpen)
  }
  const revalidated = resolveTarget(currentHosts())
  if ('reply' in revalidated) {
    return revalidated.reply
  }
  target = revalidated.target
  // Why: a share still connecting has no home yet, and remembering the click would report the
  // hand-off as done while main drops the request id the later listing needs.
  const connecting = (): boolean =>
    readHostBots(target).some((bot) => bot.id === botId && isSharedBotPlaceholder(bot))
  const stillConnecting = (): PluginViewReply =>
    fail(
      requestId,
      'action_unavailable',
      'This shared bot is still connecting; try again once its host lists it.'
    )
  if (connecting()) {
    return stillConnecting()
  }
  let revalidationFailure: PluginViewReply | null = null
  // A host whose bots were not read yet is refreshed by the sidebar's own open path.
  const opened = await openBotHomeTabById(
    { hostId: target, id: botId },
    {
      current: () => !expired(),
      beforeEffect: async () => {
        const active = await stillActive()
        if (!active.active) {
          return false
        }
        const next = resolveTarget(currentHosts())
        if ('reply' in next) {
          revalidationFailure = next.reply
          return false
        }
        if (next.target !== target) {
          revalidationFailure = fail(requestId, 'bot_not_found', `No bot ${botId} is on ${target}.`)
          return false
        }
        return true
      },
      deferSharedPlaceholder: false
    }
  )
  if (revalidationFailure) {
    return revalidationFailure
  }
  if (opened) {
    return { requestId, ok: true }
  }
  // A refresh inside the open may have just found the share's placeholder row.
  if (connecting()) {
    return stillConnecting()
  }
  const afterOpen = await stillActive()
  return afterOpen.active
    ? fail(requestId, 'bot_not_found', `No bot ${botId} is on ${target}.`)
    : inactive(afterOpen)
}
