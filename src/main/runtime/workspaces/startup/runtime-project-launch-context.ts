import type { RuntimeRepoSelector } from '../catalog/runtime-repo-selector'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { Repo } from '#shared/repository/repo-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type RuntimeProjectLaunchContextHost = {
  resolveRepoSelector(selector: RuntimeRepoSelector): Promise<Repo>
  requireStore(): RuntimeStore
}

export class RuntimeProjectLaunchContext {
  constructor(private readonly host: RuntimeProjectLaunchContextHost) {}

  async detect(
    repoSelector: RuntimeRepoSelector,
    onlyTuiAgent?: TuiAgent,
    options?: { wakeWslDistro?: boolean }
  ) {
    const repo = await this.host.resolveRepoSelector(repoSelector)
    const { detectProjectLaunchContext } =
      await import('../../../preflight/workspace-agent-detection')
    return detectProjectLaunchContext(this.host.requireStore(), repo, onlyTuiAgent, options)
  }
}
