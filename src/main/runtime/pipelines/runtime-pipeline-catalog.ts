import { OrcaRuntimeWithWindowOwnership } from '../window-ownership/orca-runtime-window-ownership'

export abstract class OrcaRuntimeWithPipelineCatalog extends OrcaRuntimeWithWindowOwnership {
  async listPipelines(repoSelector?: string) {
    const { readPipelineCatalog } = await import('../../pipelines/read-pipelines')
    const repo = repoSelector ? await this.showRepo(repoSelector) : undefined
    return readPipelineCatalog(repo, this.requireStore().listSavedPipelines?.() ?? [])
  }
}
