import type { IncomingMessage, ServerResponse } from 'node:http'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botA2aService } from './bot-a2a-services'

export function botA2aIngress(
  runtime: OrcaRuntimeService,
  track: (work: () => Promise<void>) => Promise<void>
) {
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (!request.url?.startsWith('/a2a/')) {
      return false
    }
    const unavailable = () => {
      if (!response.headersSent && !response.destroyed) {
        response.writeHead(503).end()
      }
    }
    void track(() =>
      Promise.all([botA2aService(runtime), import('./bot-a2a-http')])
        .then(async ([service, { botA2aHttp }]) => {
          await botA2aHttp(service, (id) =>
            service.isAvailable(id)
              ? runtime.parts.bots.records.list().find((bot) => bot.id === id)?.name
              : undefined
          )(request, response)
        })
        .catch(unavailable)
    )
    return true
  }
}
