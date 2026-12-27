import type { FeatureInteractionId } from '../../../../shared/feature-education/interactions/feature-interaction-catalog'
import { isBrowserPaneUiRuntimeRpcParams } from '../../../../shared/remote-runtime/rpc/runtime-rpc-feature-interaction-source'
import type { OrcaRuntimeService } from '../../orca-runtime'

export function getRuntimeFeatureInteractionId(
  method: string,
  result: unknown,
  rawParams?: unknown
): FeatureInteractionId | null {
  if (
    method === 'browser.profileImportFromBrowser' ||
    method === 'browser.profileImportSitesFromBrowser' ||
    method === 'browser.profileRefreshCookies'
  ) {
    return hasBooleanResult(result, 'ok') ? 'cookie-import' : null
  }
  if (method === 'browser.profileClearDefaultCookies' || method === 'browser.profileClearCookies') {
    return hasBooleanResult(result, 'cleared') ? 'cookie-import' : null
  }
  // Stream control (unsubscribe, frame acks) is not a browser-use interaction.
  if (method.startsWith('browser.screencast.')) {
    return null
  }
  if (method.startsWith('browser.') && isBrowserPaneUiRuntimeRpcParams(rawParams)) {
    return null
  }
  if (method.startsWith('browser.') && !method.startsWith('browser.profile')) {
    return 'agent-browser-use'
  }
  if (method.startsWith('emulator.')) {
    return null
  }
  if (method === 'computer.permissions') {
    return 'computer-use-setup'
  }
  if (
    method.startsWith('computer.') &&
    method !== 'computer.capabilities' &&
    method !== 'computer.permissionsStatus'
  ) {
    return 'computer-use'
  }
  // Read-only lookups (opening a chat, resolving its workspace, forking it) are not orchestration use.
  if (method === 'orchestration.partyLocation' || method === 'orchestration.sessionActiveRuns') {
    return null
  }
  // A paired Orca polls these in the background, even while nobody uses orchestration.
  if (method === 'orchestration.peerMailPull' || method === 'orchestration.peerMailAck') {
    return null
  }
  return method.startsWith('orchestration.') ? 'agent-orchestration' : null
}

export function recordRuntimeFeatureInteraction(
  runtime: OrcaRuntimeService,
  method: string,
  result: unknown,
  alreadyRecorded?: Set<FeatureInteractionId>,
  rawParams?: unknown
): void {
  const id = getRuntimeFeatureInteractionId(method, result, rawParams)
  if (!id || alreadyRecorded?.has(id)) {
    return
  }
  try {
    runtime.parts.commands.recordFeatureInteraction(id)
    alreadyRecorded?.add(id)
  } catch {
    // Best-effort education state must not break runtime tools.
  }
}

function hasBooleanResult(value: unknown, key: string): boolean {
  return (
    value !== null && typeof value === 'object' && (value as Record<string, unknown>)[key] === true
  )
}
