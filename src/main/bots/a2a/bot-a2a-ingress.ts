import type { IncomingMessage, ServerResponse } from 'node:http'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botA2aService } from './bot-a2a-services'

export function botA2aIngress(runtime: OrcaRuntimeService) {
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (!request.url?.startsWith('/a2a/')) {
      return false
    }
    const unavailable = () => {
      if (!response.headersSent && !response.destroyed) {
        response.writeHead(503).end()
      }
    }
    void Promise.all([botA2aService(runtime), import('./bot-a2a-http')])
      .then(([service, { botA2aHttp }]) => {
        botA2aHttp(service, (id) =>
          service.isAvailable(id)
            ? runtime.bots.list().find((bot) => bot.id === id)?.name
            : undefined
        )(request, response)
      })
      .catch(unavailable)
    return true
  }
}
