import { AgentCard } from '@a2a-js/sdk'
import type { A2aPublication } from './bot-a2a-store'

export function botAgentCard(
  publication: A2aPublication,
  name: string,
  executionSupported: boolean
): AgentCard {
  return AgentCard.fromJSON({
    name,
    description: executionSupported
      ? publication.description
      : 'Execution unavailable: the configured runtime cannot enforce the published reply-only boundary.',
    version: publication.id,
    supportedInterfaces: [
      {
        url: `${publication.baseUrl}/a2a/${publication.botId}`,
        protocolBinding: 'JSONRPC',
        protocolVersion: '1.0'
      }
    ],
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: 'bearer' } } },
    securityRequirements: [{ schemes: { bearer: { list: [] } } }],
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills: executionSupported
      ? [
          {
            id: 'conversation',
            name: 'Reply-only conversation',
            description: publication.description,
            tags: ['conversation', 'text', 'reply-only']
          }
        ]
      : []
  })
}
