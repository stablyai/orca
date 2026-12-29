import type { OrcaRuntimeService } from '../orca-runtime'

export async function listRuntimePipelines(
  runtime: Pick<OrcaRuntimeService, 'showRepo' | 'parts'>,
  repoSelector?: string
) {
  const { readPipelineCatalog } = await import('../../pipelines/read-pipelines')
  const repo = repoSelector ? await runtime.showRepo(repoSelector) : undefined
  const saved = runtime.parts.host.requireStore().parts.pipelines?.listSavedPipelines() ?? []
  return readPipelineCatalog(repo, saved)
}
