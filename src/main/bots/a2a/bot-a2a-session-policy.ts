import { botA2aExecutionSupported } from '#shared/bots/bot-a2a-execution-policy'
import type { Bot } from '#shared/bot-types'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionRuntimeDeps } from '../../runtime/agent-session/installation/structured-agent-session-runtime-contract'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'

export type BotSessionWiring = Required<
  Pick<
    StructuredAgentSessionRuntimeDeps,
    | 'resolveSessionInstructions'
    | 'resolveSessionEnv'
    | 'resolveSessionToolServers'
    | 'launchTools'
    | 'resolveSessionLinkedSkills'
    | 'resolveSessionOwnSkills'
    | 'prepareSessionLinkedSkills'
    | 'reportSessionLinkedSkills'
    | 'prepareSessionLaunch'
    | 'onProviderSwitched'
    | 'onContextCleared'
    | 'resolveDefaultTargetSelection'
    | 'configuredPermissionMode'
    | 'turnContext'
    | 'readOnlySession'
    | 'quietTurnEnd'
    | 'isBotHome'
  >
>
type Wiring = BotSessionWiring
export type BotA2aSessionPolicy = {
  isSession: (sessionId: string) => boolean
  verifyLaunch?: (sessionId: string, botId: string, externalExpected: boolean) => Promise<void>
  instructions: (botId: string, sessionId: string) => Promise<string>
}

export function withBotA2aSessionPolicy(
  wiring: Wiring,
  policy: BotA2aSessionPolicy | undefined,
  botOfRecord: (record: AgentSessionRecord) => Bot | null
): Wiring {
  if (!policy) {
    return wiring
  }
  const external = policy.isSession
  return {
    ...wiring,
    readOnlySession: (id) => (external(id) ? 'external-a2a' : wiring.readOnlySession(id)),
    resolveSessionInstructions: async (...args) => {
      const [record, , , , readOnly] = args
      if (readOnly !== 'external-a2a' && !external(record.sessionId)) {
        return wiring.resolveSessionInstructions(...args)
      }
      const bot = botOfRecord(record)
      if (!bot || !botA2aExecutionSupported(record.provider) || bot.agent !== record.provider) {
        throw new Error(
          'The configured Bot runtime cannot enforce the published reply-only boundary'
        )
      }
      return policy.instructions(bot.id, record.sessionId)
    },
    resolveSessionEnv: async (record, launch, readOnly) =>
      readOnly === 'external-a2a' || external(record.sessionId)
        ? {
            CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
            CLAUDE_CODE_ENABLE_CFC: '0',
            CLAUDE_CODE_PLUGIN_DIRS: '',
            ENABLE_CLAUDEAI_MCP_SERVERS: 'false'
          }
        : wiring.resolveSessionEnv(record, launch, readOnly),
    prepareSessionLaunch: async (...args) => {
      const [record, , readOnly] = args
      const bot = botOfRecord(record)
      if (bot) {
        await policy.verifyLaunch?.(record.sessionId, bot.id, readOnly === 'external-a2a')
      }
      if (readOnly !== 'external-a2a' && !external(record.sessionId)) {
        await wiring.prepareSessionLaunch(...args)
      } else if (readOnly !== undefined && readOnly !== 'external-a2a') {
        throw new Error('External A2A session classification changed during launch')
      }
    },
    onProviderSwitched: Object.assign(
      async (...args: Parameters<Wiring['onProviderSwitched']>) => {
        if (!external(args[0].sessionId)) {
          await wiring.onProviderSwitched(...args)
        }
      },
      {
        ownerHomeSwitchKey: (record, target, typedBy) =>
          external(record.sessionId)
            ? undefined
            : wiring.onProviderSwitched.ownerHomeSwitchKey?.(record, target, typedBy),
        isOwnerHomeSwitch: (record, target, typedBy) =>
          !external(record.sessionId) &&
          (wiring.onProviderSwitched.isOwnerHomeSwitch?.(record, target, typedBy) ?? false)
      } satisfies Partial<Wiring['onProviderSwitched']>
    ),
    onContextCleared: async (...args) => {
      if (!external(args[0].sessionId)) {
        await wiring.onContextCleared(...args)
      }
    },
    resolveDefaultTargetSelection: (record) =>
      external(record.sessionId) ? undefined : wiring.resolveDefaultTargetSelection(record),
    configuredPermissionMode: (agent, record) =>
      external(record.sessionId)
        ? { mode: null, agentOverride: false }
        : wiring.configuredPermissionMode(agent, record),
    resolveSessionToolServers: async (...args) =>
      external(args[0].sessionId)
        ? SessionMcpTools.none
        : wiring.resolveSessionToolServers(...args),
    resolveSessionOwnSkills: async (record) =>
      external(record.sessionId) ? [] : wiring.resolveSessionOwnSkills(record),
    prepareSessionLinkedSkills: async (record) =>
      external(record.sessionId) ? NO_LINKED_SKILLS : wiring.prepareSessionLinkedSkills(record),
    resolveSessionLinkedSkills: async (record) =>
      external(record.sessionId) ? NO_LINKED_SKILLS : wiring.resolveSessionLinkedSkills(record),
    reportSessionLinkedSkills: (...args) => {
      if (!external(args[0])) {
        wiring.reportSessionLinkedSkills(...args)
      }
    },
    turnContext: {
      plan: (...args) =>
        external(args[0]) ? Promise.resolve(null) : wiring.turnContext.plan(...args),
      launchUpdate: async (...args) =>
        external(args[0]) ? null : ((await wiring.turnContext.launchUpdate?.(...args)) ?? null),
      launchedInstructions: (id) =>
        external(id) ? null : (wiring.turnContext.launchedInstructions?.(id) ?? null),
      openedInstructions: (id, prompt) => {
        if (!external(id)) {
          wiring.turnContext.openedInstructions?.(id, prompt)
        }
      },
      unrun: (id, messageId) =>
        external(id) ? undefined : wiring.turnContext.unrun?.(id, messageId),
      providerDisconnected: (id) => {
        if (!external(id)) {
          wiring.turnContext.providerDisconnected?.(id)
        }
      },
      compacted: (id, ...context) => {
        if (!external(id)) {
          wiring.turnContext.compacted?.(id, ...context)
        }
      },
      compactionGeneration: (id) =>
        external(id) ? 0 : (wiring.turnContext.compactionGeneration?.(id) ?? 0),
      mentions: async (...args) =>
        external(args[0]) ? null : ((await wiring.turnContext.mentions?.(...args)) ?? null),
      writerLine: async (...args) =>
        external(args[0]) ? null : ((await wiring.turnContext.writerLine?.(...args)) ?? null),
      mailRule: (...args) =>
        external(args[0]) ? null : (wiring.turnContext.mailRule?.(...args) ?? null),
      dispose: () => wiring.turnContext.dispose?.(),
      turnRunning: (id) => {
        if (!external(id)) {
          wiring.turnContext.turnRunning?.(id)
        }
      },
      handedOver: (...args) => {
        if (!external(args[0])) {
          wiring.turnContext.handedOver?.(...args)
        }
      },
      turnEnded: (...args) => {
        if (!external(args[0])) {
          wiring.turnContext.turnEnded?.(...args)
        }
      },
      turnReplied: (...args) => {
        if (!external(args[0])) {
          wiring.turnContext.turnReplied?.(...args)
        }
      }
    } satisfies Required<BotSessionWiring['turnContext']>
  }
}
