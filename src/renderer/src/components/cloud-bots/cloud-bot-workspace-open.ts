// Open a taken-over bot workspace on this device: main wakes it and gets a single-device grant with
// the bot access assertion; the pairing link then goes through the normal add-server path and the
// workspace joins the sidebar like any paired cloud workspace (it is not added to the team list).
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { connectAndReveal } from '@/components/cloud-workspaces/open-cloud-workspace'
import type { WorkspaceView } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import type { CloudBotsFailure } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { workBranchName } from './cloud-bot-continue'

export function cloudBotOpenFailureCopy(failure: CloudBotsFailure): string {
  if (failure.code === 'takeover_not_active') {
    // Retryable while the bot's writes are still being stopped (WS-5).
    return failure.retryable
      ? translate(
          'cloudBots.open.fencing',
          'Still stopping the bot’s writes. Try again in a moment.'
        )
      : translate(
          'cloudBots.open.takeoverEnded2',
          'Your takeover ended. Take over this task again to open it.'
        )
  }
  if (failure.code === 'not_found') {
    return translate('cloudBots.open.unavailable', 'This workspace can’t be opened.')
  }
  return cloudBotsFailureCopy(failure, translate)
}

export async function openCloudBotWorkspace(
  runId: string,
  workspace: WorkspaceView,
  name: string
): Promise<boolean> {
  return openPaired(
    { runId, workspaceId: workspace.workspaceId },
    name,
    workBranchName(workspace.workRef),
    cloudBotOpenFailureCopy
  )
}

function savedWorkFailureCopy(failure: CloudBotsFailure): string {
  if (failure.code === 'not_found') {
    return translate('cloudBots.saved.gone', 'That old workspace is gone, so it can’t be opened.')
  }
  return cloudBotsFailureCopy(failure, translate)
}

/**
 * Open the caller's kept old workspace after a handback (`open_saved_work`, DESIGN 13.19): the same
 * pairing path, read-only. Their unpushed work is there to copy; pushes from it are refused.
 */
export async function openCloudBotSavedWork(
  target: { runId: string; workspaceId: string; sandboxId: string },
  name: string
): Promise<boolean> {
  const ok = await openPaired(target, name, undefined, savedWorkFailureCopy)
  if (ok) {
    toast.info(
      translate(
        'cloudBots.saved.readOnly',
        'Your old workspace is read-only. Copy what you need from it; pushes from it are refused.'
      )
    )
  }
  return ok
}

async function openPaired(
  target: { runId: string; workspaceId: string; sandboxId?: string },
  name: string,
  branch: string | undefined,
  failureCopy: (failure: CloudBotsFailure) => string
): Promise<boolean> {
  const api = window.api.cloudBots
  if (!api) {
    return false
  }
  const opened = await api.openWorkspace(target)
  if (!opened.ok) {
    toast.error(failureCopy(opened.error))
    return false
  }
  const added = await window.api.runtimeEnvironments.verifyAndAddFromPairingCode({
    name,
    pairingCode: opened.value.pairingCode
  })
  if (!added.ok) {
    toast.error(
      translate(
        'auto.components.cloudWorkspaces.verifyFailed',
        "Couldn't connect this computer to the workspace. Your files are safe. Try again."
      )
    )
    return false
  }
  // Bound like any paired cloud workspace, so its lease is renewed while it's in front.
  await window.api.cloudWorkspaces
    .bindEnvironment(opened.value.sandboxId, added.environment.id, opened.value.grantId)
    .catch(() => undefined)
  const outcome = await connectAndReveal(added.environment.id, name, {}, branch)
  if (!outcome.ok) {
    toast.error(outcome.message)
  }
  return outcome.ok
}
