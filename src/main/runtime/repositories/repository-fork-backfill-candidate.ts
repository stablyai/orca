import { getRepoSshConnectionId } from '../../../shared/execution-host/execution-host'
import type { Repo } from '../../../shared/repository/repo-types'
import { isWslMoveRepoBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'

export function canProbeRepositoryMetadata(repo: Repo): boolean {
  return repo.kind !== 'folder' && !getRepoSshConnectionId(repo) && !isWslMoveRepoBlocked(repo)
}
