import * as z from 'zod'
import { getRequiredStringFlag } from '../arguments/flags'
import type { HandlerContext, CommandHandler } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  PIPELINE_EVENT_STREAM_CAPABILITY,
  PIPELINE_EVENT_STREAM_METHODS as methods,
  PIPELINE_EVENT_STREAM_VERSION as schemaVersion,
  PipelineEventCursor,
  PipelineEventError,
  PipelineEventSelector,
  PipelineEventSnapshot,
  type PipelineEventCliFrame
} from '../../shared/pipelines/v2/pipeline-event-stream-contract'
import { readPipelineInput } from './pipeline-input-json'
import { followPipelineEvents, pipelineEventCliFailure } from './pipeline-event-follow'

const description = z.looseObject({
  schemaVersion: z.literal(schemaVersion),
  capability: z.literal(PIPELINE_EVENT_STREAM_CAPABILITY)
})
export const PIPELINE_EVENT_COMMAND_HANDLERS = {
  'pipeline stream describe': (ctx) => runEventCommand(ctx, 'describe'),
  'pipeline stream snapshot': (ctx) => runEventCommand(ctx, 'snapshot'),
  'pipeline stream follow': (ctx) => runEventCommand(ctx, 'follow')
} satisfies Record<string, CommandHandler>

async function runEventCommand(ctx: HandlerContext, command: 'describe' | 'snapshot' | 'follow') {
  try {
    if (ctx.flags.get('api-version') !== '3') {
      throw new RuntimeClientError('invalid_argument', 'This command requires --api-version 3')
    }
    const discovery = await ctx.client.call<unknown>(methods.describe)
    if (!description.safeParse(discovery.result).success) {
      throw new RuntimeClientError(
        'capability_unavailable',
        'The runtime lacks pipeline event streaming'
      )
    }
    if (command === 'describe') {
      await writeLine(discovery.result)
      return
    }
    const selector = PipelineEventSelector.parse({
      id: getRequiredStringFlag(ctx.flags, 'id'),
      projectId: getRequiredStringFlag(ctx.flags, 'project-id'),
      expectedInstanceId: getRequiredStringFlag(ctx.flags, 'instance-id'),
      expectedRuntimeId: ctx.flags.has('runtime-id')
        ? getRequiredStringFlag(ctx.flags, 'runtime-id')
        : discovery._meta.runtimeId
    })
    const untilTerminal =
      ctx.flags.get('until-terminal') === true || ctx.flags.get('until-terminal') === 'true'
    const resume = ctx.flags.has('input-file') || ctx.flags.has('input-json')
    if (resume) {
      const cursor = PipelineEventCursor.parse(await readPipelineInput(ctx, 65536, true))
      process.exitCode = await followPipelineEvents(
        ctx.client,
        { ...selector, cursor },
        writeLine,
        untilTerminal
      )
      return
    }
    const { result } = await ctx.client.call<unknown>(methods.snapshot, selector)
    const refusal = PipelineEventError.safeParse(result)
    if (refusal.success) {
      await writeLine(refusal.data)
      process.exitCode = 1
      return
    }
    const parsed = PipelineEventSnapshot.safeParse(result)
    if (!parsed.success) {
      throw new RuntimeClientError('pipeline_stream_unavailable', 'Invalid pipeline snapshot')
    }
    const snapshot = parsed.data
    if (
      snapshot.projectId !== selector.projectId ||
      snapshot.watermark.scope.runId !== selector.id ||
      snapshot.watermark.scope.workspaceInstanceId !== selector.expectedInstanceId
    ) {
      throw new RuntimeClientError(
        'pipeline_cursor_scope_mismatch',
        'The snapshot belongs to a different pipeline'
      )
    }
    await writeLine(snapshot)
    if (command === 'follow' && !(untilTerminal && isTerminal(snapshot.run.state))) {
      process.exitCode = await followPipelineEvents(
        ctx.client,
        { ...selector, cursor: snapshot.watermark },
        writeLine,
        untilTerminal,
        snapshot.run.revision
      )
    }
  } catch (error) {
    const frame: PipelineEventCliFrame = pipelineEventCliFailure(
      error instanceof z.ZodError || error instanceof SyntaxError
        ? new RuntimeClientError('invalid_argument', 'Invalid pipeline selector or cursor')
        : error
    )
    await writeLine(frame)
    process.exitCode = 1
  }
}

function isTerminal(state: PipelineEventSnapshot['run']['state']): boolean {
  return state === 'completed' || state === 'failed' || state === 'cancelled'
}

async function writeLine(value: unknown): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(`${JSON.stringify(value)}\n`, (error) =>
      error ? reject(error) : resolve()
    )
  })
}
