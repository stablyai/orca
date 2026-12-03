import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'
import type { HandlerContext } from '../dispatch/dispatch'
import type { HandlerGroup } from '../dispatch/handler-group-manifest'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { PipelineTriggerResult } from '../../shared/pipelines/pipeline-trigger-contract'
import { PIPELINE_JSON_MAX_BYTES } from '../../shared/pipelines/v3/canonical-json'
import {
  PIPELINE_TRIGGER_METHODS,
  PIPELINE_V3_TRIGGER_METHODS,
  PipelineTriggerBindParams,
  PipelineTriggerBindResult,
  PipelineTriggerRunParams,
  PipelineV3TriggerBindParams,
  PipelineV3TriggerRunParams
} from '../../shared/rpc-contract/pipeline-trigger-params'
import { readPipelineInput, readPipelineText } from './pipeline-input-json'

const commands = {
  run: {
    v2: PipelineTriggerRunParams,
    v3: PipelineV3TriggerRunParams,
    result: PipelineTriggerResult,
    summary: 'Run a pinned published workflow with typed inputs'
  },
  bind: {
    v2: PipelineTriggerBindParams,
    v3: PipelineV3TriggerBindParams,
    result: PipelineTriggerBindResult,
    summary: 'Bind a pinned published workflow to Automations'
  }
} as const

const names = ['run', 'bind'] as const

export const PIPELINE_TRIGGER_COMMAND_SPECS: CommandSpec[] = names.map((command) => ({
  path: ['pipeline', 'trigger', command],
  summary: commands[command].summary,
  usage: `orca pipeline trigger ${command} --api-version <2|3> --input-file <json> [--json]`,
  allowedFlags: [...LOCAL_COMMAND_FLAGS, 'api-version', 'input-file', 'input-json']
}))

export const PIPELINE_TRIGGER_HANDLERS = Object.fromEntries(
  names.map((command) => [
    `pipeline trigger ${command}`,
    async (ctx: HandlerContext) => {
      const version = ctx.flags.get('api-version')
      if (version !== '2' && version !== '3') {
        throw new RuntimeClientError(
          'invalid_argument',
          'This command requires --api-version 2 or 3'
        )
      }
      const schemas = commands[command]
      const methods = version === '3' ? PIPELINE_V3_TRIGGER_METHODS : PIPELINE_TRIGGER_METHODS
      const schema = version === '3' ? schemas.v3 : schemas.v2
      const input =
        version === '3'
          ? JSON.parse(await readPipelineText(ctx, 2 * PIPELINE_JSON_MAX_BYTES + 4096, true, true))
          : await readPipelineInput(ctx, 65536, true)
      const params = schema.parse(input)
      const response = await ctx.client.call<unknown>(methods[command], params)
      printResult(
        { ...response, result: commands[command].result.parse(response.result) },
        ctx.json,
        (result) => JSON.stringify(result, null, 2)
      )
    }
  ])
)

export const PIPELINE_TRIGGER_HANDLER_GROUP: HandlerGroup = {
  name: 'pipeline-trigger',
  keys: Object.keys(PIPELINE_TRIGGER_HANDLERS),
  load: async () => PIPELINE_TRIGGER_HANDLERS
}
