// `orca://cloud-bots/run?id=…&task=…` from `orca cloud bots open`: show the run, and with a task offer
// (one click) to open its worktree through the run view's own Open path (openCloudBotWorkspace, whose
// main-side access call passes only the `operate` holder whose takeover is active). Nothing here takes over, stops or
// changes the run; a run the reader can't see reads like an invalid run link.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { RunDetail, WorkspaceView } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { cloudBotsCall, cloudBotsFailureCopy } from './cloud-bots-call'
import { openCloudBotPage } from './cloud-bot-page-open'
import { openCloudBotWorkspace } from './cloud-bot-workspace-open'

/** The run view offers Open on the same terms; the server still decides. */
export function canOpenFromLink(run: Pick<RunDetail, 'me'>, workspace: WorkspaceView): boolean {
  return run.me.capabilities.includes('operate') && workspace.takeoverState === 'active'
}

export async function openCloudBotRunTarget(runId: string, taskKey: string | null): Promise<void> {
  const result = await cloudBotsCall('getRun', { runId })
  if (!result.ok) {
    const { code } = result.error
    toast.error(
      code === 'not_found' || code === 'capability_required'
        ? translate('cloudBots.link.invalid', 'This link isn’t valid. It may have been revoked.')
        : cloudBotsFailureCopy(result.error, translate)
    )
    return
  }
  const run = result.value
  openCloudBotPage({ botId: run.botId, view: 'runs', runId: run.runId })
  if (!taskKey) {
    return
  }
  const workspace = run.workspaces.find((entry) => entry.taskKey === taskKey)
  if (!workspace) {
    toast.info(translate('cloudBots.open.unavailable', 'This workspace can’t be opened.'))
    return
  }
  if (!canOpenFromLink(run, workspace)) {
    // Taking over is the run view's own confirmed action, never a link's.
    toast.info(
      translate(
        'cloudBots.open.takeOverFirst',
        'Take over this task in the run to open its workspace.'
      )
    )
    return
  }
  const task = run.tasks.find((entry) => entry.taskKey === taskKey)
  const name = `${run.botName ?? 'Cloud bot'} · ${task?.title ?? taskKey}`
  // A link can come from anywhere, so opening (which pairs this computer with the worktree) waits
  // for one click here, as the run view's Open button does.
  toast.info(
    translate('cloudBots.open.confirmFromLink', 'Open the workspace for {{task}}?', {
      task: task?.title ?? taskKey
    }),
    {
      action: {
        label: translate('cloudBots.open.confirmAction', 'Open workspace'),
        onClick: () => void openCloudBotWorkspace(run.runId, workspace, name)
      }
    }
  )
}
