import type { CommandSpec } from '../discovery/command-spec'
import type { HandlerContext } from '../dispatch/dispatch'
import type { HandlerGroup } from '../dispatch/handler-group-manifest'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import { RuntimeClientError } from '../runtime/connection/types'
import { printResult } from '../output/command-result-output'
import { readPipelineInput } from './pipeline-input-json'
import {
  PIPELINE_OPERATION_METHOD,
  PipelineOperationDiscoveryParams,
  PipelineOperationDiscoveryResult,
  PipelineOperationReceiptParams,
  PipelineOperationReceiptResult,
  PipelineOperationReconcileParams
} from '../../shared/rpc-contract/pipeline-v3-operation-params'

const commands = {
  list: {
    params: PipelineOperationDiscoveryParams,
    result: PipelineOperationDiscoveryResult,
    summary: 'Discover reviewed operations for a pipeline target'
  },
  receipt: {
    params: PipelineOperationReceiptParams,
    result: PipelineOperationReceiptResult,
    summary: 'Read the pinned operation receipt'
  },
  reconcile: {
    params: PipelineOperationReconcileParams,
    result: PipelineOperationReceiptResult,
    summary: 'Look up the outcome of an existing effect'
  }
} as const

const names = ['list', 'receipt', 'reconcile'] as const satisfies (keyof typeof commands)[]

export const PIPELINE_OPERATION_COMMAND_SPECS: CommandSpec[] = names.map((command) => ({
  path: ['pipeline', 'operation', command],
  summary: commands[command].summary,
  usage: `orca pipeline operation ${command} --api-version 3 (--input-file <json> | --input-json <json>) [--json]`,
  allowedFlags: [...LOCAL_COMMAND_FLAGS, 'api-version', 'input-file', 'input-json']
}))

export const PIPELINE_OPERATION_HANDLERS = Object.fromEntries(
  names.map((command) => [
    `pipeline operation ${command}`,
    async (ctx: HandlerContext) => {
      if (ctx.flags.get('api-version') !== '3') {
        throw new RuntimeClientError('invalid_argument', 'This command requires --api-version 3')
      }
      const params = commands[command].params.parse(await readPipelineInput(ctx, 65536, true))
      const response = await ctx.client.call<unknown>(PIPELINE_OPERATION_METHOD[command], params)
      printResult(
        { ...response, result: commands[command].result.parse(response.result) },
        ctx.json,
        (result) => JSON.stringify(result, null, 2)
      )
    }
  ])
)

export const PIPELINE_OPERATION_HANDLER_GROUP: HandlerGroup = {
  name: 'pipeline-operation',
  keys: Object.keys(PIPELINE_OPERATION_HANDLERS),
  load: async () => PIPELINE_OPERATION_HANDLERS
}
