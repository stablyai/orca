import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getPresentStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { resolveWorktreeCreateCwdContext } from '../workspace-selection/workspace-selector'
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
