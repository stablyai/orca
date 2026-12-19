import { ipcRenderer } from 'electron'
import type {
  AgentHookConsentAnswerResult,
  AgentHookConsentOfferRequest,
  AgentHookConsentOfferResult,
  AgentHookConsentReadResult,
  AgentHookConsentRendererAnswerRequest
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import type { PreloadApi } from '../../api-types'

export const agentHookConsentApi = {
  read: (): Promise<AgentHookConsentReadResult> => ipcRenderer.invoke('agentHookConsent:read', {}),
  offer: (request: AgentHookConsentOfferRequest): Promise<AgentHookConsentOfferResult> =>
    ipcRenderer.invoke('agentHookConsent:offer', request),
  answer: (request: AgentHookConsentRendererAnswerRequest): Promise<AgentHookConsentAnswerResult> =>
    ipcRenderer.invoke('agentHookConsent:answer', request)
} satisfies NonNullable<PreloadApi['agentHookConsent']>
