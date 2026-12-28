import type { Repo } from '../../../../../shared/repository/repo-types'
import { getRepoDisplayLabelKey } from '../../../../../shared/repository/appearance/repo-display-labels'

/** Same-named projects carry their parent folder, as the project header and filter do. */
export function hiddenProjectLabel(
  repo: Pick<Repo, 'path' | 'displayName' | 'connectionId' | 'executionHostId'>,
  labels: ReadonlyMap<string, string>
): string {
  return labels.get(getRepoDisplayLabelKey(repo)) ?? repo.displayName
}
