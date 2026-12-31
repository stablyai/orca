import { toast } from 'sonner'
import {
  isRemoteExecutionHostId,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  formatUncHostNotAllowedMessage,
  isUncHostAccessCancelledError,
  parseUncHostNotAllowedError
} from '#shared/file-access/local-file-access'
import {
  resolveRemotePathMapping,
  type ResolvedRemotePathMapping
} from '#shared/file-access/remote-path-mapping'
import { isHtmlFilePath } from '#shared/file-links/html-file-url'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type {
  ShellOpenRemoteMappedLocalRequest,
  ShellOpenRemoteMappedLocalResult
} from '#shared/shell/opening/shell-open-types'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { translate } from '@/i18n/i18n'
import { withUncHostConfirmation } from '@/lib/files/access/unc-host-confirmation'
import { basename } from '@/lib/path'

type RemoteLinkSourceOwner =
  | { kind: 'local' | 'unknown' }
  | { kind: 'runtime'; runtimeEnvironmentId: string }
  | { kind: 'ssh'; connectionId: string }

function remoteHostIdForSourceOwner(sourceOwner: RemoteLinkSourceOwner): ExecutionHostId | null {
  if (sourceOwner.kind === 'runtime') {
    return toRuntimeExecutionHostId(sourceOwner.runtimeEnvironmentId)
  }
  if (sourceOwner.kind === 'ssh') {
    return toSshExecutionHostId(sourceOwner.connectionId)
  }
  return null
}

function displayNameForPath(pathValue: string): string {
  return basename(pathValue) || pathValue
}

function showOutsideMappingToast(pathValue: string): void {
  toast.error(
    translate(
      'auto.lib.files.remoteMappedLocalOpen.outsideMapping',
      "Blocked opening '{{value0}}' because it resolves outside the mapped local folder.",
      { value0: displayNameForPath(pathValue) }
    )
  )
}

function showRemoteMappedOpenFailureToast(
  result: ShellOpenRemoteMappedLocalResult,
  remotePath: string,
  mode: 'open' | 'reveal'
): void {
  if (result.status === 'opened' || result.status === 'revealed') {
    return
  }
  if (result.status === 'unconfirmed') {
    toast.info(
      translate(
        'auto.lib.files.remoteMappedLocalOpen.unconfirmed',
        "Opening '{{value0}}' on this computer. The system opener has not confirmed launch yet.",
        { value0: displayNameForPath(remotePath) }
      )
    )
    return
  }
  if (result.status === 'outside-mapping') {
    showOutsideMappingToast(remotePath)
    return
  }
  if (result.status === 'not-found') {
    toast.error(
      translate(
        'auto.lib.files.remoteMappedLocalOpen.notFound',
        'Local copy not found: {{value0}}',
        { value0: result.localPath }
      )
    )
    return
  }
  const name = displayNameForPath(remotePath)
  toast.error(
    mode === 'reveal'
      ? translate(
          'auto.lib.files.remoteMappedLocalOpen.revealFailed',
          "Failed to reveal '{{value0}}' on this computer.",
          { value0: name }
        )
      : translate(
          'auto.lib.files.remoteMappedLocalOpen.openFailed',
          "Failed to open '{{value0}}' on this computer.",
          { value0: name }
        )
  )
}

export function notifyRemoteMappedLocalOpenFailure(
  remotePath: string,
  mode: 'open' | 'reveal'
): void {
  showRemoteMappedOpenFailureToast({ status: 'failed' }, remotePath, mode)
}

async function invokeOpenRemoteMappedLocalPathWithUncConfirm(
  openMapped: NonNullable<NonNullable<typeof window.api.shell>['openRemoteMappedLocalPath']>,
  request: ShellOpenRemoteMappedLocalRequest,
  isCurrent: () => boolean = () => true
): Promise<{ result: ShellOpenRemoteMappedLocalResult | undefined; cancelled: boolean }> {
  let lastDeniedResult:
    | Extract<ShellOpenRemoteMappedLocalResult, { status: 'unc-host-not-allowed' }>
    | undefined
  try {
    const result = await withUncHostConfirmation(async () => {
      if (!isCurrent()) {
        return undefined
      }
      const response = await openMapped(request)
      if (response?.status === 'unc-host-not-allowed') {
        lastDeniedResult = response
        throw new Error(formatUncHostNotAllowedMessage(response.uncHost))
      }
      return response
    })
    return { result, cancelled: false }
  } catch (error) {
    if (isUncHostAccessCancelledError(error)) {
      return { result: lastDeniedResult, cancelled: true }
    }
    if (parseUncHostNotAllowedError(error) && lastDeniedResult) {
      return { result: lastDeniedResult, cancelled: false }
    }
    throw error
  }
}

export function findRemotePathMappingForHost(
  settings: Pick<GlobalSettings, 'remotePathMappings'> | null | undefined,
  hostId: string | null | undefined,
  remotePath: string | null | undefined
): ResolvedRemotePathMapping | null {
  if (isPairedWebClientWindow()) {
    return null
  }
  return resolveRemotePathMapping({
    mappings: settings?.remotePathMappings,
    hostId,
    remotePath
  })
}

export async function openRemoteMappedLocalFile({
  hostId,
  remotePath,
  mode,
  line,
  column,
  htmlHash
}: {
  hostId: ExecutionHostId
  remotePath: string
  mode: 'open' | 'reveal'
  line?: number | null
  column?: number | null
  htmlHash?: string
}): Promise<ShellOpenRemoteMappedLocalResult> {
  const openMapped =
    typeof window !== 'undefined' ? window.api?.shell?.openRemoteMappedLocalPath : undefined
  if (!openMapped || isPairedWebClientWindow() || !isRemoteExecutionHostId(hostId)) {
    const result: ShellOpenRemoteMappedLocalResult = { status: 'unmapped' }
    showRemoteMappedOpenFailureToast(result, remotePath, mode)
    return result
  }
  const location =
    typeof line === 'number' && Number.isInteger(line) && line > 0
      ? { line, ...(typeof column === 'number' && column > 0 ? { column } : {}) }
      : undefined
  const forwardedHtmlHash = htmlHash && isHtmlFilePath(remotePath) ? htmlHash : undefined
  let result: ShellOpenRemoteMappedLocalResult
  let cancelled = false
  try {
    const outcome = await invokeOpenRemoteMappedLocalPathWithUncConfirm(openMapped, {
      hostId,
      remotePath,
      mode,
      ...(location ? { location } : {}),
      ...(forwardedHtmlHash ? { htmlHash: forwardedHtmlHash } : {})
    })
    cancelled = outcome.cancelled
    result = outcome.result ?? { status: 'failed' }
  } catch {
    result = { status: 'failed' }
  }
  if (!cancelled) {
    showRemoteMappedOpenFailureToast(result, remotePath, mode)
  }
  return result
}

/**
 * Attempts a default-click local open when a saved mapping for `(hostId, remotePath)` has
 * `openLocallyByDefault` enabled. Returns `'handled'` when opened/revealed/blocked, or `'fallback'`
 * so the caller continues with the existing remote host open behavior.
 */
export async function tryOpenRemoteMappedLocalDefault({
  settings,
  hostId,
  remotePath,
  line,
  column,
  htmlHash,
  isCurrent = () => true
}: {
  settings: Pick<GlobalSettings, 'remotePathMappings'> | null | undefined
  hostId: ExecutionHostId | null | undefined
  remotePath: string
  line?: number | null
  column?: number | null
  htmlHash?: string
  isCurrent?: () => boolean
}): Promise<'handled' | 'fallback'> {
  if (!hostId || !isRemoteExecutionHostId(hostId)) {
    return 'fallback'
  }
  const matched = findRemotePathMappingForHost(settings, hostId, remotePath)
  if (!matched?.mapping.openLocallyByDefault) {
    return 'fallback'
  }
  const openMapped =
    typeof window !== 'undefined' ? window.api?.shell?.openRemoteMappedLocalPath : undefined
  if (!openMapped) {
    return 'fallback'
  }
  const location =
    typeof line === 'number' && Number.isInteger(line) && line > 0
      ? { line, ...(typeof column === 'number' && column > 0 ? { column } : {}) }
      : undefined
  const forwardedHtmlHash = htmlHash && isHtmlFilePath(remotePath) ? htmlHash : undefined
  let result: ShellOpenRemoteMappedLocalResult | undefined
  let cancelled = false
  try {
    const outcome = await invokeOpenRemoteMappedLocalPathWithUncConfirm(
      openMapped,
      {
        hostId,
        remotePath,
        mode: 'open',
        requireDefaultEnabled: true,
        ...(location ? { location } : {}),
        ...(forwardedHtmlHash ? { htmlHash: forwardedHtmlHash } : {})
      },
      isCurrent
    )
    cancelled = outcome.cancelled
    result = outcome.result
  } catch {
    return isCurrent() ? 'fallback' : 'handled'
  }
  if (!isCurrent() || cancelled) {
    return 'handled'
  }
  if (!result) {
    return 'fallback'
  }
  if (
    result.status === 'opened' ||
    result.status === 'revealed' ||
    result.status === 'unconfirmed'
  ) {
    return 'handled'
  }
  if (result.status === 'outside-mapping') {
    showOutsideMappingToast(remotePath)
    return 'handled'
  }
  return 'fallback'
}

export async function tryOpenRemoteSourceOwnerLinkLocally({
  settings,
  sourceOwner,
  remotePath,
  line,
  column,
  lineTarget,
  anchor,
  htmlHash,
  isCurrent
}: {
  settings: Pick<GlobalSettings, 'remotePathMappings'> | null | undefined
  sourceOwner: RemoteLinkSourceOwner
  remotePath: string
  line?: number | null
  column?: number | null
  lineTarget?: { line: number; column?: number } | null
  anchor?: string | null
  htmlHash?: string
  isCurrent?: () => boolean
}): Promise<boolean> {
  const hostId = remoteHostIdForSourceOwner(sourceOwner)
  if (!hostId) {
    return false
  }
  const resolvedLine = line ?? lineTarget?.line ?? null
  const resolvedColumn = column ?? lineTarget?.column ?? null
  const resolvedHash = htmlHash ?? (anchor ? `#${anchor}` : undefined)
  return (
    (await tryOpenRemoteMappedLocalDefault({
      settings,
      hostId,
      remotePath,
      line: resolvedLine,
      column: resolvedColumn,
      htmlHash: resolvedHash,
      isCurrent
    })) === 'handled'
  )
}
