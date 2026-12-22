import type {
  ComputerActionResult,
  ComputerLaunchAppResult,
  ComputerListAppsResult,
  ComputerListWindowsResult,
  ComputerProviderCapabilities,
  ComputerSnapshotResult
} from '../../../shared/computer/computer-use-runtime-types'
import type {
  ComputerBatchResult,
  ComputerCancelRunResult
} from '../../../shared/computer/computer-batch-types'
import {
  normalizeComputerActionResult,
  rejectContradictedComputerAction
} from '../action-contracts/computer-action-verification-normalization'
import { validateComputerSidecarPasteText } from '../action-contracts/computer-sidecar-paste-validation'
import { isComputerBatchApprovalPending } from '../batch/computer-batch-oversight'
import { assertTeamAllowsComputerUse } from '../computer-team-policy'
import { RuntimeClientError } from '../runtime-client-error'
import { getForkedChildEntryPath } from '../../worker-threads/forked-child-entry-path'
import {
  ComputerSidecarProcess,
  computerSidecarMissingMessage,
  type ComputerSidecarMethod
} from './computer-sidecar-process'

// Bundled beside orcad.js on servers and under out/main on desktop.
export const COMPUTER_SIDECAR_ENTRY_FILENAME = 'computer-sidecar.js'
export { computerSidecarMissingMessage }

let sidecar: ComputerSidecarProcess | null = null

export async function callComputerSidecarListApps(): Promise<ComputerListAppsResult> {
  return (await getComputerSidecar().call('listApps', {})) as ComputerListAppsResult
}

export async function callComputerSidecarCapabilities(): Promise<ComputerProviderCapabilities> {
  return (await getComputerSidecar().call('capabilities', {})) as ComputerProviderCapabilities
}

export async function callComputerSidecarLaunchApp(
  params: unknown
): Promise<ComputerLaunchAppResult> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sidecar returns the provider's launchApp result unchanged, like its sibling calls.
  return (await getComputerSidecar().call('launchApp', params)) as ComputerLaunchAppResult
}

export async function callComputerSidecarListWindows(
  params: unknown
): Promise<ComputerListWindowsResult> {
  return (await getComputerSidecar().call('listWindows', params)) as ComputerListWindowsResult
}

export async function callComputerSidecarSnapshot(
  params: unknown
): Promise<ComputerSnapshotResult> {
  return (await getComputerSidecar().call('getAppState', params)) as ComputerSnapshotResult
}

/** `admit` runs right before the batch is sent to a started sidecar; a throw keeps it from being sent. */
export async function callComputerSidecarRunSteps(
  params: unknown,
  admit?: () => void
): Promise<ComputerBatchResult> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sidecar returns the batch executor's result unchanged, like its sibling calls.
  return (await getComputerSidecar().call('runSteps', params, {
    beforeSend: admit
  })) as ComputerBatchResult
}

export async function callComputerSidecarCancelRun(
  params: unknown
): Promise<ComputerCancelRunResult> {
  // Why: stopping must work even where starting is refused, and must never start a sidecar.
  const stopped = sidecar?.callStop(params)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sidecar returns the batch executor's cancel result unchanged.
  return stopped ? ((await stopped) as ComputerCancelRunResult) : { cancelled: false }
}

export async function callComputerSidecarAction(
  method: Exclude<
    ComputerSidecarMethod,
    | 'capabilities'
    | 'listApps'
    | 'launchApp'
    | 'listWindows'
    | 'getAppState'
    | 'runSteps'
    | 'cancelRun'
  >,
  params: unknown
): Promise<ComputerActionResult> {
  refuseWhileAskingApproval()
  const validation = validateComputerSidecarPasteText(method, params)
  if (validation) {
    await validation
  }
  const reply = await getComputerSidecar().call(method, params, {
    admit: async () => {
      // Why again, a turn later: an action queued behind a batch gets here just as that batch's question opens.
      await new Promise((resolve) => setImmediate(resolve))
      refuseWhileAskingApproval()
    }
  })
  return rejectContradictedComputerAction(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sidecar returns the provider's action result unchanged, like its sibling calls.
    normalizeComputerActionResult(reply as ComputerActionResult)
  )
}

function refuseWhileAskingApproval(): void {
  if (isComputerBatchApprovalPending()) {
    throw new RuntimeClientError(
      'computer_approval_pending',
      'Orca is asking the user whether agents may control an app. No computer action runs until they answer.'
    )
  }
}

function getComputerSidecar(): ComputerSidecarProcess {
  assertTeamAllowsComputerUse()
  if (!sidecar) {
    sidecar = new ComputerSidecarProcess(getForkedChildEntryPath(COMPUTER_SIDECAR_ENTRY_FILENAME))
  }
  return sidecar
}
