import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { installedAgentRefusal } from '#shared/agent-launch/catalog/tui-agent-selection'
import { readInstalledAgentsOnHost } from '../../preflight/installed-agents'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { changeOriginOf } from '../../../callers/rpc-change-origin'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { isBotAgent } from '#shared/bot-types'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botHomeOfSession } from '#shared/bots/chats/bot-home-of'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { SetAgentParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-set-agent-params'
import { isBotBackgroundRun } from '../../../../../bots/automations/bot-background-run-records'
import { createBotProviderSwitchSync } from '../../../../../bots/chats/bot-provider-switch-sync'
import { chatPersonOf } from '../../../../../bots/team-share/chat-tab-person'
import { dispatchStarterOf } from '../../../../../bots/team-share/dispatch-starter'
import { createChatOrcaSessionIdResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveStructuredWorkerIdentityForSession } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { defineMethod, InvalidArgumentError, notShared } from '../../../core'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from '../creation/structured-agent-session-gate'

export const STRUCTURED_AGENT_SESSION_SET_AGENT_METHOD = defineMethod({
  name: 'agentSession.setAgent',
  ...notShared('workspace'),
  callers: { phone: 'refused', teammate: 'refused' },
  params: SetAgentParams,
  handler: async (params, ctx) => {
    const { runtime, orchestrationCompatibilityEvidence: evidence } = ctx
    if (
      ctx.caller?.kind !== 'local-cli' ||
      ctx.plugin !== undefined ||
      ctx.pairedDeviceId !== undefined ||
      ctx.clientKind !== undefined ||
      (ctx.callerScope && ctx.callerScope.kind !== 'owner') ||
      evidence?.host
    ) {
      throw new InvalidArgumentError('Only the local owner can change a chat agent.')
    }
    requireStructuredAgentAudience(ctx, params.agent)
    const host = await requireInstalledStructuredHost(ctx, params.sessionId)
    const store = readAgentSessionRecordStore()
    const resolved = resolveLineageRunningSession(store, params.sessionId)
    if (
      !store ||
      resolved.kind !== 'here' ||
      !isOrcaSessionId(resolved.sessionId) ||
      (await requireInstalledStructuredHost(ctx, resolved.sessionId)) !== host
    ) {
      throw new InvalidArgumentError('No local structured chat with this session ID.')
    }
    const sessionId = resolved.sessionId
    const rootOf = createChatOrcaSessionIdResolver(store)
    const root = rootOf(sessionId)
    const botForChat = () =>
      botOfHomeWorkspace(runtime.bots.list(), resolved.record.location.workspaceId)
    const original = botForChat()
    const home = original && botHomeOfSession(original, sessionId, rootOf)
    const checkOwner = () => {
      const bots = runtime.bots.list()
      const { terminalHandle: handle, paneKey, agentSessionId: asking } = evidence ?? {}
      const caller = handle
        ? { kind: 'terminal' as const, handle, paneKey }
        : { kind: 'system' as const }
      const db = runtime.getExistingOrchestrationDb()
      if (
        dispatchStarterOf(runtime, bots, caller, ctx.callerScope) !== 'owner' ||
        (handle && db?.dispatchLookup.getLatestDispatchForTerminal(handle, paneKey))
      ) {
        throw new InvalidArgumentError('Use your own terminal outside a worker.')
      }
      const current = resolveLineageRunningSession(store, params.sessionId)
      const bot = botForChat()
      if (
        current.kind !== 'here' ||
        current.sessionId !== sessionId ||
        current.record.location.workspaceId !== resolved.record.location.workspaceId ||
        rootOf(sessionId) !== root ||
        !isOrcaSessionId(root) ||
        bot?.id !== original?.id ||
        (bot && botHomeOfSession(bot, sessionId, rootOf)) !== home
      ) {
        throw new InvalidArgumentError('The chat or its Home changed. Check the session ID.')
      }
      for (const id of new Set([
        sessionId,
        root,
        ...resolved.lineage,
        ...(asking ? [asking] : [])
      ])) {
        const record = store.getRecord(id)
        const person = chatPersonOf(runtime, bots, id)
        if (
          !record ||
          !isNativeLocalLocation(record.location) ||
          store.isSessionUnreadable?.(id) ||
          (store.listClearedFrom?.(id)?.length ?? 0) > 1 ||
          isBotGroupMemberSession(id) ||
          isBotBackgroundRun(runtime.lookAround, record) ||
          resolveStructuredWorkerIdentityForSession(id, db) ||
          person.starter !== 'owner' ||
          person.tab !== 'owner' ||
          runtime.parts.chats.chatTabPeople(id).some((p) => p !== 'owner')
        ) {
          throw new InvalidArgumentError(
            'Only personal workspace chats and owner bot chats are eligible.'
          )
        }
      }
      if (bot && (!isBotAgent(params.agent) || (home && home !== 'owner'))) {
        throw new InvalidArgumentError('Choose a supported agent for your own bot chat.')
      }
    }
    checkOwner()
    // Check the root again inside the bot controller's own serialized write.
    const sync =
      home === 'owner'
        ? createBotProviderSwitchSync({
            botOfRecord: botForChat,
            rootOfSession: rootOf,
            bots: {
              setHome: (id, of, pointer, update) => {
                checkOwner()
                return runtime.bots.setHome(
                  id,
                  of,
                  { ...pointer, onlyIfSameHomeRoot: rootOf },
                  update
                )
              }
            }
          })
        : undefined
    return host.mutations.setAgent(
      { ...params, sessionId },
      {
        checkOwner,
        origin: changeOriginOf(ctx, 'composer'),
        readCatalog: async (query) => {
          const workspacePath =
            query.workspacePath ??
            (await runtime.parts.chats.modelCatalogWorkspaceFolder.resolve(
              `id:${resolved.record.location.workspaceId}`
            ))
          if (!workspacePath || parseWslUncPath(workspacePath)) {
            return { origin: 'unknown' }
          }
          if (isTuiAgent(params.agent)) {
            const { agents, settings } = await readInstalledAgentsOnHost(
              runtime,
              { kind: 'local' },
              params.agent
            )
            if (installedAgentRefusal(params.agent, agents, settings.disabledTuiAgents)) {
              return { origin: 'unknown' }
            }
          }
          return host.reads.readModelCatalog({ ...query, workspacePath })
        },
        homeSync: sync,
        defaultMatches: () => {
          const bot = botForChat()
          return (
            bot?.id === original?.id &&
            bot?.agent === params.agent &&
            bot.chatAgent === params.agent &&
            bot.launch?.model === params.model &&
            bot.launch.options?.effort === params.effort &&
            botHomeOfSession(bot, sessionId, rootOf) === 'owner'
          )
        }
      }
    )
  }
})
