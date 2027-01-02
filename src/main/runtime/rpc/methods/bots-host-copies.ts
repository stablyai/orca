// The coordinator's copies of its fleet hosts' bots: read them after a host is gone, delete one, or
// make the bot again on this computer or another fleet host.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  BotCreate,
  BotHostCopiesList,
  BotHostCopyRef,
  BotHostCopyRevive
} from '#shared/rpc-contract/bots-params'
import { hostBotCopyCreateParams, type HostBotCopyHost } from '#shared/bots/host-bot-copy'
import { COORDINATOR_HOST_ID } from '#shared/orchestration/hosts/host-registry-contract'
import {
  deleteHostBotCopy,
  getHostBotCopy,
  listHostBotCopies
} from '../../../bots/host-bot-copies/host-bot-copy-store'
import { requireFleetOwner } from '../../orchestration/fleet-dashboard/fleet-owner-gate'
import { refuseUntrustedHost } from '../../orchestration/hosts/host-start-target'
import { defineMethod, InvalidArgumentError } from '../core'
import { sendBotFirstTurn } from './bots/roster/bots-create'

const CREATE_TIMEOUT_MS = 30_000
const CreatedBot = lazyZodSchema(() =>
  z.object({ bot: z.object({ id: z.string(), name: z.string() }).passthrough() })
)

export const BOT_HOST_COPY_METHODS = [
  defineMethod({
    name: 'bots.hostCopies.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotHostCopiesList,
    handler: async ({ environmentId }, context) => {
      requireFleetOwner(context, 'Reading a gone host’s bots')
      const { runtime } = context
      const copies = listHostBotCopies(
        runtime.parts.orchestration.getOrchestrationDb(),
        environmentId
      )
      const paired = new Set(
        (await runtime.parts.orchestration.listOrchestrationWorkerServers().catch(() => [])).map(
          (server) => server.environmentId
        )
      )
      const hosts = new Map<string, HostBotCopyHost>()
      for (const copy of copies) {
        const host = hosts.get(copy.environmentId) ?? {
          environmentId: copy.environmentId,
          hostName: copy.hostName,
          gone: !paired.has(copy.environmentId),
          bots: []
        }
        host.bots.push(copy)
        hosts.set(copy.environmentId, host)
      }
      return { hosts: [...hosts.values()] }
    }
  }),
  defineMethod({
    name: 'bots.hostCopies.delete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotHostCopyRef,
    handler: ({ environmentId, botId }, context) => {
      requireFleetOwner(context, 'Deleting a gone host’s bot')
      return {
        deleted: deleteHostBotCopy(
          context.runtime.parts.orchestration.getOrchestrationDb(),
          environmentId,
          botId
        )
      }
    }
  }),
  defineMethod({
    name: 'bots.hostCopies.revive',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotHostCopyRevive,
    handler: async ({ environmentId, botId, to }, context) => {
      requireFleetOwner(context, 'Moving a gone host’s bot')
      const { runtime } = context
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const copy = getHostBotCopy(db, environmentId, botId)
      if (!copy) {
        throw new InvalidArgumentError('Orca has no copy of that bot.')
      }
      // The copy is the gone host's text: it passes the same check as an owner's New bot.
      const checked = BotCreate.safeParse(hostBotCopyCreateParams(copy))
      if (!checked.success) {
        throw new InvalidArgumentError(
          `Orca can’t make ${copy.definition.name} again: ${checked.error.issues[0]?.message ?? 'its copy is not valid'}.`
        )
      }
      const params = checked.data
      let made: { id: string | null; name: string }
      let on: string | null = null
      if (!to || to === COORDINATOR_HOST_ID) {
        runtime.parts.bots.records.assertEnabled()
        const bot = await runtime.parts.bots.records.create(params)
        sendBotFirstTurn(runtime, bot)
        made = bot
      } else {
        const target = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(to)
        if (target.environmentId === environmentId) {
          throw new InvalidArgumentError(`The bot is still on ${target.name}.`)
        }
        // Its prompts go only to the owner's own fleet hosts that take named work.
        if (target.sharedHost) {
          throw new InvalidArgumentError(
            `${target.name} is another person’s computer shared with you; move the bot to one of your own.`
          )
        }
        refuseUntrustedHost(runtime, target)
        const reply = CreatedBot.safeParse(
          await runtime.parts.orchestration.callOrchestrationWorkerServer(
            target.environmentId,
            'bots.create',
            params,
            CREATE_TIMEOUT_MS
          )
        )
        // Created there even when its answer is unreadable: the copy goes either way.
        made = reply.success ? reply.data.bot : { id: null, name: params.name }
        on = target.name
      }
      // The bot lives again elsewhere; this copy would only list it twice.
      deleteHostBotCopy(db, environmentId, botId)
      return { bot: { id: made.id, name: made.name }, on }
    }
  })
]
