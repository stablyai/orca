import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { resolvePerforceCopyComposerChoice } from '@/components/perforce-copies/perforce-copy-composer-choice'
import {
  buildQuickCreationRequest as buildRequest,
  type QuickCreationRequestInput
} from './quick-creation-request'

export type { QuickSubmitOptions } from './quick-creation-request'

// Why its own module: upstream keeps quick-creation-execution.ts at max-lines, so the Perforce copy
// choice is resolved here and the execution hook only names the host it resolves for.

/** The quick-create request, with the composer's Perforce copy choice for the workspace's host. */
export async function buildQuickCreationRequest(
  input: Omit<QuickCreationRequestInput, 'perforceCopy'> & {
    perforceHostId: Parameters<typeof resolvePerforceCopyComposerChoice>[1]
    perforceCopyChoices: Parameters<typeof resolvePerforceCopyComposerChoice>[2]
  }
): Promise<WorktreeCreationRequest> {
  const { perforceHostId, perforceCopyChoices, ...rest } = input
  const perforceCopy = await resolvePerforceCopyComposerChoice(
    rest.repoId,
    perforceHostId,
    perforceCopyChoices
  )
  return buildRequest({ ...rest, perforceCopy })
}
