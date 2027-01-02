import { toast } from 'sonner'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { KeepChangesStatus } from '#shared/updater/keep-changes-update'
import { translate } from '@/i18n/i18n'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { captureAgentTabLaunchContext } from '@/lib/agent-session/launch/pane/agent-tab-launch-context'
import { resolveDefaultAgentForWorktree } from '@/lib/agent-session/launch/shortcuts/agent-tab-shortcuts'
import { useAppStore } from '@/store/index'
import { revealFloatingWorkspacePanel } from '@/store/workspaces/floating/floating-workspace-panel-reveal'

type Conflict = Extract<KeepChangesStatus, { phase: 'conflict' }>
type FailedBuild = {
  version: string
  source: { folder: string; checkout: string }
  logPath?: string
}

function conflictPrompt({ version, change, files, folder, checkout }: Conflict): string {
  return `Resolve the conflicts from moving my own change to Orca onto the official v${version}.

Folder: ${folder}
My change: ${change}
Files with conflicts:
${files.map((file) => `- ${file}`).join('\n')}

A \`git cherry-pick\` of my change is stopped in that folder. HEAD holds the official version plus my earlier changes; the incoming side is my change.

1. Read both sides and why each was made (\`git show CHERRY_PICK_HEAD\`, \`git log\` for the official side).
2. Keep the official behavior and what my change does. If both cannot be kept, ask me which one I want, in plain words, before you choose.
3. Remove every conflict marker, \`git add\` the files, then run \`git -c core.editor=true cherry-pick --continue\`.

Work only in that folder. Do not edit ${checkout}, which is my own copy. Do not run \`git cherry-pick --skip\`, \`--abort\` or \`--quit\`, and do not push. If nothing of my change is left after resolving, stop there and tell me to press Continue in Orca's update card.

Orca notices when the commit is finished, moves my remaining changes and builds the app. Finish by telling me in one or two sentences what you kept.`
}

function failedBuildPrompt({ version, source, logPath }: FailedBuild): string {
  return `My own changes to Orca were moved onto the official v${version} without conflicts, but the app no longer builds.

Folder: ${source.folder}
Build log: ${logPath ?? 'none'}

1. Find the first real error in the log and why my changes no longer fit the new version.
2. Fix it in that folder. Keep the official behavior and what my changes do. If both cannot be kept, ask me which one I want, in plain words, before you choose.
3. Check it with \`pnpm tc:node\`, \`pnpm tc:web\` and \`pnpm tc:cli\`, then commit the fix there.

Work only in that folder. Do not edit ${source.checkout}, which is my own copy, and do not push. If my changes are not the cause, such as a missing tool, tell me what to do instead of working around it.

Finish by telling me in one or two sentences what was wrong, and to press Try again in Orca's update card.`
}

export const launchConflictAgent = (conflict: Conflict): Promise<boolean> =>
  launchUpdateAgent(conflict.folder, conflictPrompt(conflict))

export const launchFailedBuildAgent = (failed: FailedBuild): Promise<boolean> =>
  launchUpdateAgent(failed.source.folder, failedBuildPrompt(failed))

/** Opens the default agent on the update's folder. False when no agent started. */
async function launchUpdateAgent(folder: string, prompt: string): Promise<boolean> {
  const worktreeId = FLOATING_TERMINAL_WORKTREE_ID
  const agent = await resolveDefaultAgentForWorktree(useAppStore.getState, worktreeId).catch(
    () => null
  )
  if (!agent) {
    toast.error(
      translate(
        'updates.keepChanges.noAgent',
        'No agent was found on this Mac. Fix the files yourself, then continue.'
      )
    )
    return false
  }
  if (!revealFloatingWorkspacePanel(useAppStore.getState())) {
    return false
  }
  const outcome = launchAgentInNewTabWithOutcome({
    requestId: createNonSecureContextUuid(),
    ...captureAgentTabLaunchContext(worktreeId),
    agent,
    worktreeId,
    initialCwd: folder,
    prompt,
    promptDelivery: 'submit-after-ready',
    launchSource: 'conflict_resolution'
  })
  if (!outcome || 'refused' in outcome) {
    return false
  }
  return outcome.promptDeliveryResult
    ? outcome.promptDeliveryResult.then(
        ({ delivered }) => delivered,
        () => false
      )
    : true
}
