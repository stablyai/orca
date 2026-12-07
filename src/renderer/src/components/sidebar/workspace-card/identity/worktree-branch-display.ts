import 'react'

import '@/i18n/i18n'
import { localBranchName } from '../../../../../../shared/git/refs/local-branch-name'
import '../activity/worktree-card-empty-inputs'

export function branchDisplayName(branch: string): string {
  return localBranchName(branch)
}
