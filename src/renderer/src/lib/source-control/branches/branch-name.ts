import { localBranchName } from '../../../../../shared/git/refs/local-branch-name'

export function branchName(branch: string): string {
  return localBranchName(branch)
}
