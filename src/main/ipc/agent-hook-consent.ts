import { ipcMain } from 'electron'
import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isPluginAgentHookConsentTarget,
  type AgentHookConsentTarget
} from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  agentHookConsentOfferRequestSchema,
  agentHookConsentReadRequestSchema,
  agentHookConsentRendererAnswerRequestSchema,
  isChoiceAllowedForConsentSurface,
  type AgentHookConsentAnswerResult,
  type AgentHookConsentContext,
  type AgentHookConsentError,
  type AgentHookConsentOfferResult,
  type AgentHookConsentReadResult
} from '../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import {
  AgentHookConsentService,
  getAgentHookConsentService,
  type AgentHookConsentStore
} from '../agent-hooks/installation/agent-hook-consent-service'
import { recordAgentHookConsentError } from '../agent-hooks/installation/agent-hook-consent-telemetry'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

export type RegisterAgentHookConsentHandlersOptions = {
  active?: boolean
  service?: Pick<AgentHookConsentService, 'read' | 'offer' | 'answer'>
}

const ipcError = (code: AgentHookConsentError['code']) => ({
  status: 'error' as const,
  error: { stage: 'ipc' as const, code }
})

function safeGetSettings(store: AgentHookConsentStore) {
  try {
    return store.getSettings()
  } catch {
    return null
  }
}

export function registerAgentHookConsentHandlers(
  store: AgentHookConsentStore,
  ipc: IpcHandleRegistrar = ipcMain,
  options: RegisterAgentHookConsentHandlersOptions = {}
): void {
  const active = options.active ?? AGENT_HOOK_CONSENT_ACTIVE
  if (!active) {
    return
  }
  let scopedService: AgentHookConsentService | null = null
  const resolveService = (): Pick<AgentHookConsentService, 'read' | 'offer' | 'answer'> =>
    options.service ??
    (options.active === undefined
      ? getAgentHookConsentService(store)
      : (scopedService ??= new AgentHookConsentService(store, { active })))

  const reportIpc = (
    error: unknown,
    details: {
      reason?: 'invalid_data'
      agent?: AgentHookConsentTarget
      context?: Pick<AgentHookConsentContext, 'surface' | 'launchSource'>
    } = {}
  ): void => {
    recordAgentHookConsentError(safeGetSettings(store), 'ipc', error, { active, ...details })
  }

  const dispatch = async <T>(
    run: () => Promise<T>,
    details?: {
      agent?: AgentHookConsentTarget
      context?: Pick<AgentHookConsentContext, 'surface' | 'launchSource'>
    }
  ): Promise<T | { status: 'error'; error: AgentHookConsentError }> => {
    try {
      return await run()
    } catch (error) {
      reportIpc(error, details)
      return ipcError('unavailable')
    }
  }

  ipc.handle(
    'agentHookConsent:read',
    async (_event, ...args: unknown[]): Promise<AgentHookConsentReadResult> => {
      const parsed = args.length === 1 ? agentHookConsentReadRequestSchema.safeParse(args[0]) : null
      if (!parsed?.success) {
        reportIpc(null, { reason: 'invalid_data' })
        return ipcError('invalid_request')
      }
      return dispatch(() => resolveService().read())
    }
  )

  ipc.handle(
    'agentHookConsent:offer',
    async (_event, ...args: unknown[]): Promise<AgentHookConsentOfferResult> => {
      const parsed =
        args.length === 1 ? agentHookConsentOfferRequestSchema.safeParse(args[0]) : null
      if (!parsed?.success) {
        reportIpc(null, { reason: 'invalid_data' })
        return ipcError('invalid_request')
      }
      const { agent, context } = parsed.data
      return dispatch(() => resolveService().offer(agent, context), { agent, context })
    }
  )

  ipc.handle(
    'agentHookConsent:answer',
    async (_event, ...args: unknown[]): Promise<AgentHookConsentAnswerResult> => {
      const parsed =
        args.length === 1 ? agentHookConsentRendererAnswerRequestSchema.safeParse(args[0]) : null
      if (!parsed?.success) {
        reportIpc(null, { reason: 'invalid_data' })
        return ipcError('invalid_request')
      }
      if (
        !isChoiceAllowedForConsentSurface(parsed.data.choice, parsed.data.context.surface) ||
        (parsed.data.choice === 'settings_remove' &&
          isPluginAgentHookConsentTarget(parsed.data.agent))
      ) {
        reportIpc(null, {
          reason: 'invalid_data',
          agent: parsed.data.agent,
          context: parsed.data.context
        })
        return ipcError('invalid_request')
      }
      const { agent, context } = parsed.data
      return dispatch(() => resolveService().answer(parsed.data), { agent, context })
    }
  )
}
