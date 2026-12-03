import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import type { CommandSpec } from '../discovery/command-spec'
import type { HandlerContext } from '../dispatch/dispatch'
import type { HandlerGroup } from '../dispatch/handler-group-manifest'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { PIPELINE_WEB_FIXTURE_PROCESS_TIMEOUT_MS } from '../../shared/pipelines/v3/pipeline-web-fixture'
import {
  PIPELINE_WEB_FIXTURE_METHODS,
  PipelineWebFixtureDescribeResult,
  PipelineWebFixtureReadResult,
  PipelineWebFixtureRunResult
} from '../../shared/rpc-contract/pipeline-v3-web-fixture-params'
import { readPipelineText } from './pipeline-input-json'

const commands = {
  describe: {
    summary: 'Discover the local web fixture recipe and its prerequisites',
    result: PipelineWebFixtureDescribeResult
  },
  run: { summary: 'Run the pinned local web fixture recipe', result: PipelineWebFixtureRunResult },
  report: {
    summary: 'Read the committed fixture report for a scoped Run',
    result: PipelineWebFixtureReadResult
  }
}
const names = ['describe', 'run', 'report'] as const

export const PIPELINE_WEB_FIXTURE_COMMAND_SPECS: CommandSpec[] = names.map((command) => ({
  path: ['pipeline', 'web-fixture', command],
  summary: commands[command].summary,
  usage: `orca pipeline web-fixture ${command} --api-version 3 --input-file <json|-> [--json]`,
  allowedFlags: [...LOCAL_COMMAND_FLAGS, 'api-version', 'input-file']
}))

const handlers = Object.fromEntries(
  names.map((command) => [
    `pipeline web-fixture ${command}`,
    async (ctx: HandlerContext) => {
      if (ctx.flags.get('api-version') !== '3') {
        throw new RuntimeClientError('invalid_argument', 'This command requires --api-version 3')
      }
      const response = await ctx.client.call<unknown>(
        PIPELINE_WEB_FIXTURE_METHODS[command],
        { codec: 'canonical-json@1', jsonText: await readPipelineText(ctx, 65536, true, true) },
        command === 'run'
          ? { timeoutMs: PIPELINE_WEB_FIXTURE_PROCESS_TIMEOUT_MS + 15_000 }
          : undefined
      )
      printResult(
        { ...response, result: commands[command].result.parse(response.result) },
        ctx.json,
        (value) => JSON.stringify(value, null, 2)
      )
    }
  ])
)

export const PIPELINE_WEB_FIXTURE_HANDLER_GROUP: HandlerGroup = {
  name: 'pipeline-web-fixture',
  keys: Object.keys(handlers),
  load: async () => handlers
}
