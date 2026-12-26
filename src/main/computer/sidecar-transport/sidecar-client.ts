import { join } from 'node:path'
import type {
  ComputerActionResult,
  ComputerLaunchAppResult,
  ComputerListAppsResult,
  ComputerListWindowsResult,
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
import { currentWorkerEntryLayout } from '../../worker-threads/worker-thread-entry-path'
import { ComputerSidecarProcess, type ComputerSidecarMethod } from './computer-sidecar-process'

// Bundled beside orcad.js on servers and under out/main on desktop.
const COMPUTER_SIDECAR_ENTRY_FILENAME = 'computer-sidecar.js'

let sidecar: ComputerSidecarProcess | null = null

/** Opens the helper's window picker. Each pick has a private sidecar, so cancelling it leaves agent sessions alone. */
export async function pickDesktopWindow(requester: string, signal: AbortSignal): Promise<unknown> {
  assertTeamAllowsComputerUse()
  signal.throwIfAborted()
  const layout = currentWorkerEntryLayout(__dirname)
  const dir =
    layout.isPackaged && layout.resourcesPath
      ? join(layout.resourcesPath, 'app.asar.unpacked', 'out', 'main')
      : layout.moduleDir
  const picker = new ComputerSidecarProcess(join(dir, COMPUTER_SIDECAR_ENTRY_FILENAME))
  const close = (): void => picker.shutdown()
  signal.addEventListener('abort', close, { once: true })
  try {
    const picked = await picker.pick(requester, signal)
    // The team can turn Computer Use off while the picker waits for the person.
    assertTeamAllowsComputerUse()
    return picked
  } finally {
    signal.removeEventListener('abort', close)
    close()
  }
}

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

export async function callComputerSidecarAction(
  method: Exclude<
    ComputerSidecarMethod,
    'capabilities' | 'listApps' | 'launchApp' | 'listWindows' | 'getAppState'
  >,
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
