import type {
  ComputerActionResult,
  ComputerLaunchAppResult,
  ComputerListAppsResult,
  ComputerListWindowsResult,
  ComputerLivePreviewScope,
  ComputerWindowCapture,
  ComputerProviderCapabilities,
  ComputerSnapshotResult
} from '../../../shared/computer/computer-use-runtime-types'
import {
  normalizeComputerActionResult,
  rejectContradictedComputerAction
} from '../action-contracts/computer-action-verification-normalization'
import { validateComputerSidecarPasteText } from '../action-contracts/computer-sidecar-paste-validation'
import { assertTeamAllowsComputerUse } from '../computer-team-policy'
import { getForkedChildEntryPath } from '../../worker-threads/forked-child-entry-path'
import type { NativeActionMethod } from '../macos-native/macos-native-provider-contract'
import { ComputerSidecarProcess, computerSidecarMissingMessage } from './computer-sidecar-process'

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

export async function callComputerSidecarCaptureWindow(params: {
  pid: number
  windowId: number
  maxEdge: number
  scope: ComputerLivePreviewScope
}): Promise<ComputerWindowCapture> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sidecar returns the helper's captureWindow result unchanged, like its sibling calls.
  return (await getComputerSidecar().call('captureWindow', params)) as ComputerWindowCapture
}

export async function callComputerSidecarSnapshot(
  params: unknown
): Promise<ComputerSnapshotResult> {
  return (await getComputerSidecar().call('getAppState', params)) as ComputerSnapshotResult
}

export async function callComputerSidecarAction(
  method: NativeActionMethod,
  params: unknown
): Promise<ComputerActionResult> {
  const validation = validateComputerSidecarPasteText(method, params)
  if (validation) {
    await validation
  }
  return rejectContradictedComputerAction(
    normalizeComputerActionResult(
      (await getComputerSidecar().call(method, params)) as ComputerActionResult
    )
  )
}

function getComputerSidecar(): ComputerSidecarProcess {
  assertTeamAllowsComputerUse()
  if (!sidecar) {
    sidecar = new ComputerSidecarProcess(getForkedChildEntryPath(COMPUTER_SIDECAR_ENTRY_FILENAME))
  }
  return sidecar
}
