import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { automationTerminalLaunchInputs } from '../../../shared/automations/launch/automation-launch-setup'
import { hostQualifiedRepoSelector } from '../../runtime/workspaces/catalog/runtime-repo-selector'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { buildAutomationWorkspaceProvenance } from '../../../shared/automations/ownership/automation-workspace-provenance'
import type { Repo } from '../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../shared/repository/repo-kind'
import type { RuntimeManagedWorktreeCreateArgs } from '../../runtime/workspaces/creation/runtime-managed-worktree-create-types'
import { foldLatinAccents } from '../../../shared/text/latin-accent-folding'

type HeadlessAutomationRunForWorkspace = Pick<AutomationRun, 'id' | 'title' | 'scheduledFor'>

// A letter the ASCII slug drops (other scripts), so two automations could get the same card title.
const LETTER_DROPPED_FROM_SLUG = /(?![A-Za-z])\p{L}/u

export function buildHeadlessAutomationWorkspaceNaming(
  run: Pick<AutomationRun, 'title' | 'scheduledFor'>,
  repo: Pick<Repo, 'kind'>
): { name: string; displayName?: string; displayNameKind?: 'user' } {
  const foldedTitle = foldLatinAccents(run.title)
  // Bound names for branch/path displays while retaining a deterministic run timestamp.
  const slug = foldedTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
  const stamp = new Date(run.scheduledFor).toISOString().replace(/[-:]/g, '').slice(0, 13)
  const name = `auto-${slug || 'run'}-${stamp}`
  // A folder project also names its task folder and member branches from the label.
  if (isFolderRepo(repo) || !LETTER_DROPPED_FROM_SLUG.test(foldedTitle)) {
    return { name }
  }
  // A generated label is cut at 120 characters, which can drop the run number.
  return { name, displayName: run.title, displayNameKind: 'user' }
}

export function buildAutomationWorktreeCreateArgs({
  automation,
  run,
  repo,
  createdAt = Date.now()
}: {
  automation: Automation
  run: HeadlessAutomationRunForWorkspace
  repo: Repo
  createdAt?: number
}): RuntimeManagedWorktreeCreateArgs {
  const setup = automationTerminalLaunchInputs(automation)
  const tuiAgent = isTuiAgent(automation.agentId) ? automation.agentId : undefined
  return {
    repoSelector: hostQualifiedRepoSelector(`id:${repo.id}`, getRepoExecutionHostId(repo)),
    ...buildHeadlessAutomationWorkspaceNaming(run, repo),
    baseBranch: automation.baseBranch ?? undefined,
    setupDecision: automation.setupDecision ?? 'skip',
    // Only the approved content runs; a branch that changed it skips setup.
    ...(automation.setupTrustHash ? { approvedSetupHash: automation.setupTrustHash } : {}),
    activate: false,
    ...(tuiAgent ? { createdWithAgent: tuiAgent, startupAgent: tuiAgent } : {}),
    startupPrompt: automation.prompt,
    startupSuppressUpdatePrompt: true,
    startupTitle: run.title,
    ...(setup.extraAgentArgs ? { startupExtraAgentArgs: setup.extraAgentArgs } : {}),
    ...(setup.agentArgs !== undefined ? { startupAgentArgs: setup.agentArgs } : {}),
    ...(setup.sessionOptions ? { startupSessionOptions: setup.sessionOptions } : {}),
    telemetrySource: 'unknown',
    automationProvenance: buildAutomationWorkspaceProvenance(automation, run, repo, createdAt)
  }
}
