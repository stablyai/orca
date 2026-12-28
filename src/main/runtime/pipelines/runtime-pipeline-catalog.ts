import type { OrcaRuntimeService } from '../orca-runtime'

export async function listRuntimePipelines(
  runtime: Pick<OrcaRuntimeService, 'requireStore' | 'showRepo'>,
  repoSelector?: string
) {
  const { readPipelineCatalog } = await import('../../pipelines/read-pipelines')
  const repo = repoSelector ? await runtime.showRepo(repoSelector) : undefined
  const saved = runtime.requireStore().parts.pipelines?.listSavedPipelines() ?? []
  return readPipelineCatalog(repo, saved)
}
