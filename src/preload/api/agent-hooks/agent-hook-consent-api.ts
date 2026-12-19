import type {
  AgentHookConsentAnswerResult,
  AgentHookConsentOfferRequest,
  AgentHookConsentOfferResult,
  AgentHookConsentReadResult,
  AgentHookConsentRendererAnswerRequest
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'

export type AgentHookConsentApi = {
  read: () => Promise<AgentHookConsentReadResult>
  offer: (request: AgentHookConsentOfferRequest) => Promise<AgentHookConsentOfferResult>
  answer: (request: AgentHookConsentRendererAnswerRequest) => Promise<AgentHookConsentAnswerResult>
}
