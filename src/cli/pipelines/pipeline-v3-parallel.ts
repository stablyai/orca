import {
  ParallelBranchView,
  ParallelView
} from '../../shared/pipelines/v3/pipeline-parallel-contracts'
import { PIPELINE_PARALLEL_METHODS } from '../../shared/rpc-contract/pipeline-v3-parallel-params'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import type { HandlerGroup } from '../dispatch/handler-group-manifest'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { PIPELINE_JSON_MAX_BYTES } from '../../shared/pipelines/v3/canonical-json'
import { readPipelineText } from './pipeline-input-json'

const summaries = {
  snapshot: 'Read a parallel visit and its branch outcomes',
  receipt: 'Read the evidence for an exact parallel branch attempt',
  preserve: 'Record an owner decision to leave an unknown attempt held'
}
const commands = ['snapshot', 'receipt', 'preserve'] as const

export const PIPELINE_PARALLEL_COMMAND_SPECS: CommandSpec[] = commands.map((command) => ({
  path: ['pipeline', 'parallel', command],
  summary: summaries[command],
  usage: `orca pipeline parallel ${command} --api-version 3 --input-file <json> [--json]`,
  allowedFlags: [...LOCAL_COMMAND_FLAGS, 'api-version', 'input-file']
}))

export function pipelineV3ParallelHandlerGroup(
  readCanonicalInput: (ctx: HandlerContext) => Promise<string>
): HandlerGroup {
  const handlers: Record<string, CommandHandler> = Object.fromEntries(
    commands.map((command) => [
      `pipeline parallel ${command}`,
      async (ctx: HandlerContext) => {
        if (ctx.flags.get('api-version') !== '3') {
          throw new RuntimeClientError('invalid_argument', 'This command requires --api-version 3')
        }
        const response = await ctx.client.call<unknown>(PIPELINE_PARALLEL_METHODS[command], {
          codec: 'canonical-json@1',
          jsonText: await readCanonicalInput(ctx)
        })
        const schema = command === 'receipt' ? ParallelBranchView : ParallelView
        printResult({ ...response, result: schema.parse(response.result) }, ctx.json, (value) =>
          JSON.stringify(value, null, 2)
        )
      }
    ])
  )
  return { name: 'pipeline-parallel', keys: Object.keys(handlers), load: async () => handlers }
}

export const PIPELINE_PARALLEL_HANDLER_GROUP = pipelineV3ParallelHandlerGroup((ctx) =>
  readPipelineText(ctx, PIPELINE_JSON_MAX_BYTES, true, true)
)
