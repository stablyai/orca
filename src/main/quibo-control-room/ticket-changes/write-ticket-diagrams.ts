import { homedir } from 'node:os'
import { prepareGenerationTarget } from '../../agent-hooks/first-work/first-work-generation-target'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { runGenerationRequest } from '../../text-generation/agent-generation-request'
import { resolveCommitMessageSettings } from '../../text-generation/commit-message-text-generation'
import { spawnSourceControlAgent } from '../../text-generation/execution/source-control-agent-launch'
import type { QuiboTicketDiagrams } from '../../../shared/quibo/ticket-changes'
import { changeDiagramsPrompt, parseChangeDiagrams } from '../../../shared/quibo/ticket-diagrams'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../../shared/source-control/ai/generation/commit-message-host-key'
import { truncateDiffForPrompt } from '../../../shared/source-control/ai/generation/commit-message-prompt'
import type { TicketChangesRead } from './read-ticket-changes'

const PATCH_BUDGET = 120_000
/** For agents that take the prompt as an argument, which Windows and Linux limit. */
const SMALL_PATCH_BUDGET = 12_000

/** One tool-free run of the agent chosen for pull request text. Throws with what went wrong. */
export async function writeTicketDiagrams(
  runtime: OrcaRuntimeService,
  title: string,
  laneId: string,
  { changes, readPatch }: Extract<TicketChangesRead, { readPatch: () => Promise<string> }>
): Promise<QuiboTicketDiagrams> {
  const resolved = resolveCommitMessageSettings(
    runtime.requireStore().getSettings(),
    LOCAL_COMMIT_MESSAGE_HOST_KEY,
    'pullRequest',
    null
  )
  if (!resolved.ok) {
    throw new Error(resolved.error)
  }
  // The home folder, not the checkout: the change under review must not configure its reader.
  const prepared = await prepareGenerationTarget(
    { worktreeId: '', cwd: homedir() },
    resolved.params.agentId,
    {
      getAgentEnvResolvers: () => runtime.getCommitMessageAgentEnvironmentResolvers(),
      getGenerationRuntime: () => ({ kind: 'host' })
    }
  )
  if (prepared.kind !== 'ready' || prepared.target.kind !== 'local') {
    throw new Error("The agent's account could not be prepared.")
  }
  const target = { ...prepared.target, laneId }
  const patch = await readPatch()
  const { base, files, headOid } = changes
  const run = (budget: number): ReturnType<typeof runGenerationRequest> =>
    runGenerationRequest({
      params: resolved.params,
      prompt: changeDiagramsPrompt({
        title,
        base,
        files,
        patch: truncateDiffForPrompt(patch, budget)
      }),
      target,
      // The tool-free operation: a diff must not talk the agent into reading files for a posted diagram.
      operation: 'dictation-cleanup',
      spawnAgent: spawnSourceControlAgent
    })

  let budget = PATCH_BUDGET
  let result = await run(budget)
  if (
    !result.success &&
    (result.errorCode === 'promptTooLargeForWindows' ||
      result.errorCode === 'promptTooLargeForArgument')
  ) {
    budget = SMALL_PATCH_BUDGET
    result = await run(budget)
  }
  if (!result.success) {
    throw new Error(result.error)
  }
  const diagrams = parseChangeDiagrams(result.rawOutput)
  if (!diagrams) {
    throw new Error('The agent did not answer with two diagrams.')
  }
  return {
    ...diagrams,
    headOid,
    base,
    files,
    createdAt: new Date().toISOString(),
    agentLabel: result.agentLabel ?? null,
    partial: patch.length > budget
  }
}
