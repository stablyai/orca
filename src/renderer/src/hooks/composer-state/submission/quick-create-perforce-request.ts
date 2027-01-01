import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { resolvePerforceCopyComposerChoice } from '@/components/perforce-copies/perforce-copy-composer-choice'
import {
  buildQuickCreationRequest as buildRequest,
  type QuickCreationRequestInput,
  type QuickSubmitOptions
} from './quick-creation-request'

export type { QuickSubmitOptions }

// Why its own module: upstream keeps quick-creation-execution.ts at max-lines, so the Perforce copy
// choice and the launch inputs are read from the submit options here, and the execution hook only
// names the host the choice resolves for.

/** The quick-create request, with the composer's Perforce copy choice for the workspace's host. */
export async function buildQuickCreationRequest(
  input: Omit<QuickCreationRequestInput, 'perforceCopy' | 'launchInputs' | 'legacyLaunchInputs'> & {
    perforceHostId: Parameters<typeof resolvePerforceCopyComposerChoice>[1]
    submitOptions: QuickSubmitOptions | undefined
  }
): Promise<WorktreeCreationRequest> {
  const { perforceHostId, submitOptions, ...rest } = input
  const perforceCopy = await resolvePerforceCopyComposerChoice(
    rest.repoId,
    perforceHostId,
    submitOptions?.perforceCopyChoices
  )
  return buildRequest({
    ...rest,
    launchInputs: submitOptions?.launchInputs,
    legacyLaunchInputs: submitOptions?.legacyLaunchInputs,
    perforceCopy
  })
}
