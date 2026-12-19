import type { OrcaRuntimeService } from '../../orca-runtime'

export const PROJECT_PROBE_MS = 15_000

export function projectNameSelector(displayName: string | undefined): string | null {
  return displayName ? `name:${displayName}` : null
}

export async function resolveHostRepoSelector(
  runtime: Pick<OrcaRuntimeService, 'callOrchestrationWorkerServer'>,
  environmentId: string,
  selector: string
): Promise<string | null> {
  const answer = await runtime
    .callOrchestrationWorkerServer(environmentId, 'repo.show', { repo: selector }, PROJECT_PROBE_MS)
    .catch(() => null)
  const repo = answer && typeof answer === 'object' && 'repo' in answer ? answer.repo : null
  const name = repo && typeof repo === 'object' && 'displayName' in repo ? repo.displayName : null
  return projectNameSelector(typeof name === 'string' ? name : undefined)
}
