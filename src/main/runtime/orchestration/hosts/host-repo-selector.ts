import type { OrcaRuntimeService } from '../../orca-runtime'
import type { OrchestrationDb } from '../db/orchestration-db'
import { recordHostRepoSelector } from '../db/hosts/host-repo-store'

export const PROJECT_PROBE_MS = 15_000

export function projectNameSelector(displayName: string | undefined): string | null {
  return displayName ? `name:${displayName}` : null
}

export async function resolveHostRepoSelector(
  runtime: {
    parts: {
      orchestration: Pick<
        OrcaRuntimeService['parts']['orchestration'],
        'callOrchestrationWorkerServer'
      >
    }
  },
  environmentId: string,
  selector: string
): Promise<string | null> {
  const answer = await runtime.parts.orchestration
    .callOrchestrationWorkerServer(environmentId, 'repo.show', { repo: selector }, PROJECT_PROBE_MS)
    .catch(() => null)
  const repo = answer && typeof answer === 'object' && 'repo' in answer ? answer.repo : null
  const name = repo && typeof repo === 'object' && 'displayName' in repo ? repo.displayName : null
  return projectNameSelector(typeof name === 'string' ? name : undefined)
}

/** Saves a repo's portable name while this host can still resolve its own project IDs. */
export async function recordPortableHostRepo(
  runtime: {
    parts: {
      orchestration: Pick<
        OrcaRuntimeService['parts']['orchestration'],
        'callOrchestrationWorkerServer'
      >
    }
  },
  db: OrchestrationDb,
  environmentId: string,
  repo: string | undefined
): Promise<void> {
  if (!repo || repo.startsWith('name:')) {
    return
  }
  const portable = await resolveHostRepoSelector(runtime, environmentId, repo)
  if (portable) {
    recordHostRepoSelector(db, environmentId, repo, portable)
  }
}
