import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

export function pipelineV3ResourceHandlers(
  readCanonicalInput: (ctx: HandlerContext) => Promise<string>
) {
  return {
    'pipeline resource preview': async (ctx) => {
      if (ctx.flags.get('api-version') !== '3') {
        throw new RuntimeClientError('invalid_argument', 'This command requires --api-version 3')
      }
      const result = await ctx.client.call<unknown>('pipeline.v3.resource.preview', {
        codec: 'canonical-json@1',
        jsonText: await readCanonicalInput(ctx)
      })
      printResult(result, ctx.json, (value) => JSON.stringify(value, null, 2))
    }
  } satisfies Record<string, CommandHandler>
}
