import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag,
  getRepeatedStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import {
  resolveWorktreeCreateCwdContext,
  getOptionalWorktreeSelector,
  resolveCurrentWorktreeSelector
} from '../workspace-selection/workspace-selector'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { MAX_ORCA_YAML_BYTES } from '#shared/workspace-setup/orca-yaml-file-limit'
import { validatePipeline } from '#shared/pipelines/validate-pipeline'
import type {
  PipelineListCatalog,
  PipelineEntry,
  PipelineSummaryValidation
} from '#shared/pipelines/pipeline-catalog'

async function catalogParams({ flags, cwd, client }: HandlerContext): Promise<{ repo?: string }> {
  const repo = getPresentStringFlag(flags, 'repo')
  if (repo) {
    return { repo }
  }
  if (client.isRemote) {
    return {}
  }
  const target = await resolveWorktreeCreateCwdContext(cwd, client, true, false)
  return target.repoId ? { repo: `id:${target.repoId}` } : {}
}

function formatValidation(validation: PipelineSummaryValidation): string {
  return validation.valid
    ? `Valid pipeline: ${validation.pipeline.id} (${validation.hash})`
    : validation.diagnostics.map(({ path, message }) => `${path}: ${message}`).join('\n')
}

function formatCatalog(catalog: PipelineListCatalog): string {
  const rows = catalog.pipelines.map(
    ({ source, location, validation }) => `${source} ${location}\n${formatValidation(validation)}`
  )
  return (
    [...rows, ...catalog.warnings.map((warning) => `Warning: ${warning}`)].join('\n\n') ||
    'No saved pipelines.'
  )
}

/** Same fatal decoding as the repository reader, so a file the catalog refuses never validates here. */
function decodePipelineFile(buffer: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer)
  } catch {
    throw new Error('Pipeline file is not valid UTF-8')
  }
}

export const PIPELINE_HANDLERS: Record<string, CommandHandler> = {
  'pipeline run': async (context) => {
    const inputs: Record<string, string> = Object.create(null)
    for (const entry of getRepeatedStringFlag(context.flags, 'input')) {
      const equals = entry.indexOf('=')
      if (equals < 1) {
        throw new Error('--input must be k=v')
      }
      const key = entry.slice(0, equals)
      if (Object.hasOwn(inputs, key)) {
        throw new Error(`Duplicate input: ${key}`)
      }
      inputs[key] = entry.slice(equals + 1)
    }
    const worktree =
      (await getOptionalWorktreeSelector(context.flags, 'worktree', context.cwd, context.client)) ??
      (context.client.isRemote
        ? undefined
        : await resolveCurrentWorktreeSelector(context.cwd, context.client))
    if (!worktree) {
      throw new Error('Select the repository host workspace with --worktree')
    }
    const response = await context.client.call<{
      runId?: string
      status?: string
      dryRun?: boolean
      definition?: unknown
    }>(
      'pipelines.run',
      {
        repo: getOptionalStringFlag(context.flags, 'repo'),
        id: getRequiredStringFlag(context.flags, 'id'),
        worktree,
        inputs,
        startAt: getOptionalStringFlag(context.flags, 'start-at'),
        dryRun: context.flags.get('dry-run') === true
      },
      context.flags.has('retry-request')
        ? {
            orchestrationRequestId: getRequiredStringFlag(context.flags, 'retry-request'),
            orchestrationReplayOnly: true
          }
        : undefined
    )
    printResult(response, context.json, (result) =>
      result.dryRun ? JSON.stringify(result, null, 2) : `${result.runId}: ${result.status}`
    )
  },
  'pipeline runs': async (context) => {
    const response = await context.client.call<{
      runs: { run_id: string; pipeline_id: string; status: string }[]
    }>('pipelines.runs', await catalogParams(context))
    printResult(
      response,
      context.json,
      (result) =>
        result.runs.map((run) => `${run.run_id} ${run.pipeline_id} ${run.status}`).join('\n') ||
        'No pipeline Runs.'
    )
  },
  'pipeline status': async (context) => {
    const response = await context.client.call<{
      run: { run_id: string; pipeline_id: string; status: string; reason?: string | null }
      stages: {
        stage_id: string
        kind: string
        status: string
        attempt: number
        result: string | null
      }[]
    }>('pipelines.status', { run: getRequiredStringFlag(context.flags, 'run') })
    printResult(response, context.json, ({ run, stages }) =>
      [
        `${run.run_id} ${run.pipeline_id}: ${run.status}${run.reason ? ` (${run.reason})` : ''}`,
        ...stages.map(
          (stage) =>
            `${stage.stage_id} (${stage.kind}, attempt ${stage.attempt}): ${stage.status}${stage.status === 'waiting' ? ' for a decision in Orca' : ''}${stage.result ? `\n  ${stage.result}` : ''}`
        )
      ].join('\n')
    )
  },
  'pipeline cancel': async (context) => {
    const response = await context.client.call<{ run: { run_id: string; status: string } }>(
      'pipelines.cancel',
      { run: getRequiredStringFlag(context.flags, 'run') },
      context.flags.has('retry-request')
        ? {
            orchestrationRequestId: getRequiredStringFlag(context.flags, 'retry-request'),
            orchestrationReplayOnly: true
          }
        : undefined
    )
    printResult(response, context.json, ({ run }) => `${run.run_id}: ${run.status}`)
  },
  'pipeline gate': async (context) => {
    const response = await context.client.call<{ stages: string[] }>('pipelines.gateRemind', {
      run: getRequiredStringFlag(context.flags, 'run')
    })
    printResult(response, context.json, ({ stages }) =>
      stages.length
        ? `Asked Orca to decide: ${stages.join(', ')}`
        : 'No gate of this Run is waiting for a decision'
    )
  },
  'pipeline list': async (context) => {
    const response = await context.client.call<PipelineListCatalog>(
      'pipelines.list',
      await catalogParams(context)
    )
    printResult(response, context.json, formatCatalog)
  },
  'pipeline show': async (context) => {
    const response = await context.client.call<{ pipeline: PipelineEntry; warnings: string[] }>(
      'pipelines.show',
      { ...(await catalogParams(context)), id: getRequiredStringFlag(context.flags, 'id') }
    )
    printResult(
      response,
      context.json,
      ({ pipeline, warnings }) =>
        `${formatCatalog({ pipelines: [pipeline], warnings })}\n${pipeline.validation.valid ? JSON.stringify(pipeline.validation.pipeline, null, 2) : ''}`
    )
  },
  'pipeline validate': async (context) => {
    const file = getPresentStringFlag(context.flags, 'file')
    if (file) {
      const { buffer } = await readNodeFileWithinLimit(
        resolve(context.cwd, file),
        MAX_ORCA_YAML_BYTES,
        { regularFileOnly: true }
      )
      const validation = validatePipeline(decodePipelineFile(buffer))
      printResult(
        {
          id: randomUUID(),
          ok: true,
          result: validation,
          _meta: { runtimeId: 'local-validation' }
        },
        context.json,
        formatValidation
      )
      if (!validation.valid) {
        process.exitCode = 1
      }
      return
    }
    const response = await context.client.call<PipelineListCatalog>(
      'pipelines.list',
      await catalogParams(context)
    )
    printResult(response, context.json, formatCatalog)
    if (response.result.pipelines.some((entry) => !entry.validation.valid)) {
      process.exitCode = 1
    }
  }
}
