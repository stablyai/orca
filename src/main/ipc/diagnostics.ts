// Main owns redacted payloads and upload endpoints; validate renderer requests and enforce consent here (telemetry-error-tracking.md).

import { app, dialog, ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { arch as osArch, platform as osPlatform, release as osRelease, tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  collectDiagnosticBundle,
  deleteDiagnosticBundle,
  getDiagnosticsStatus,
  uploadDiagnosticBundle,
  type DiagnosticsStatus
} from '../observability'
import { translateMain } from '../i18n/main-i18n'
import { diagnosticsBundleFailure } from '../../shared/diagnostics/bundles/diagnostics-bundle-failure-copy'
import type { CollectedBundle } from '../observability/bundle'
import type { UploadBundleResult } from '../observability/diagnostic-bundle-upload'
import {
  resolveDiagnosticOrcaChannel,
  resolveDiagnosticTokenEndpoint
} from '../observability/diagnostic-upload-endpoint'
import { openPathWithSystemDefault } from '../system-default-open-path'

export type DiagnosticsBundlePreview = Omit<CollectedBundle, 'payload'>
type UploadBundleIpcResult = UploadBundleResult | { canceled: true }

const PENDING_BUNDLE_TTL_MS = 15 * 60 * 1000
const MAX_PENDING_BUNDLES = 8

type PendingBundle = {
  bundle: CollectedBundle
  readonly createdAtMs: number
  readonly previewFilePath: string
  ttlTimer: ReturnType<typeof setTimeout>
  previewOpened: boolean
  previewOpenAttempt: number
  previewOpenAcknowledgedAttempt: number
  previewOpenAwaitingRetry: boolean
}

const pendingBundles = new Map<string, PendingBundle>()

function prunePendingBundles(now = Date.now()): void {
  for (const [id, pending] of pendingBundles) {
    if (now - pending.createdAtMs > PENDING_BUNDLE_TTL_MS) {
      deletePendingBundle(id)
    }
  }
  while (pendingBundles.size > MAX_PENDING_BUNDLES) {
    const oldest = pendingBundles.keys().next().value as string | undefined
    if (!oldest) {
      break
    }
    deletePendingBundle(oldest)
  }
}

function rememberBundle(bundle: CollectedBundle): void {
  deletePendingBundle(bundle.bundleSubmissionId)
  const previewFilePath = writeBundlePreviewFile(bundle)
  pendingBundles.set(bundle.bundleSubmissionId, {
    bundle,
    createdAtMs: Date.now(),
    previewFilePath,
    // Expire retained payloads even if no further renderer call arrives.
    ttlTimer: schedulePendingBundleExpiry(bundle.bundleSubmissionId),
    previewOpened: false,
    previewOpenAttempt: 0,
    previewOpenAcknowledgedAttempt: 0,
    previewOpenAwaitingRetry: false
  })
  prunePendingBundles()
}

function schedulePendingBundleExpiry(bundleSubmissionId: string): ReturnType<typeof setTimeout> {
  const timer = setTimeout(() => {
    deletePendingBundle(bundleSubmissionId)
  }, PENDING_BUNDLE_TTL_MS)
  if (typeof timer === 'object' && 'unref' in timer) {
    timer.unref()
  }
  return timer
}

function toBundlePreview(bundle: CollectedBundle): DiagnosticsBundlePreview {
  return {
    bundleSubmissionId: bundle.bundleSubmissionId,
    bytes: bundle.bytes,
    spanCount: bundle.spanCount
  }
}

function getPendingBundleForUpload(bundleSubmissionId: unknown): {
  readonly bundle: CollectedBundle
  readonly payload: string
} {
  if (
    typeof bundleSubmissionId !== 'string' ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(bundleSubmissionId)
  ) {
    throw new Error('bundleSubmissionId has invalid format')
  }
  prunePendingBundles()
  const pending = pendingBundles.get(bundleSubmissionId)
  if (!pending) {
    throw diagnosticsBundleFailure('expiredBeforeSending')
  }
  if (!pending.previewOpened) {
    throw diagnosticsBundleFailure('previewNotOpened')
  }
  // Preview files are editable; upload only main's retained redacted bytes.
  return { bundle: pending.bundle, payload: pending.bundle.payload }
}

function getPendingPreviewBundle(bundleSubmissionId: unknown): PendingBundle {
  if (
    typeof bundleSubmissionId !== 'string' ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(bundleSubmissionId)
  ) {
    throw new Error('bundleSubmissionId has invalid format')
  }
  prunePendingBundles()
  const pending = pendingBundles.get(bundleSubmissionId)
  if (!pending) {
    throw diagnosticsBundleFailure('expiredBeforeOpening')
  }
  return pending
}

function discardPendingBundle(bundleSubmissionId: unknown): void {
  if (
    typeof bundleSubmissionId !== 'string' ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(bundleSubmissionId)
  ) {
    throw new Error('bundleSubmissionId has invalid format')
  }
  deletePendingBundle(bundleSubmissionId)
}

function deletePendingBundle(bundleSubmissionId: string): void {
  const pending = pendingBundles.get(bundleSubmissionId)
  if (pending) {
    clearTimeout(pending.ttlTimer)
    deletePreviewFile(pending.previewFilePath)
    pendingBundles.delete(bundleSubmissionId)
  }
}

function getPreviewDirectory(): string {
  let base: string
  try {
    base = app.getPath('temp')
  } catch {
    base = tmpdir()
  }
  return join(base, 'orca-diagnostic-bundle-previews')
}

function writeBundlePreviewFile(bundle: CollectedBundle): string {
  const previewDirectory = getPreviewDirectory()
  mkdirSync(previewDirectory, { mode: 0o700, recursive: true })
  const previewFilePath = join(previewDirectory, `${bundle.bundleSubmissionId}.ndjson`)
  writeFileSync(previewFilePath, bundle.payload, { encoding: 'utf8', mode: 0o600 })
  return previewFilePath
}

function deletePreviewFile(filePath: string): void {
  try {
    if (existsSync(filePath)) {
      unlinkSync(filePath)
    }
  } catch {
    /* best effort */
  }
}

function isTicketId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(value)
}

async function confirmBundleUpload(bundle: CollectedBundle): Promise<boolean> {
  const result = await dialog.showMessageBox({
    type: 'question',
    buttons: [
      translateMain('auto.main.ipc.diagnostics.uploadConfirm.send', 'Send'),
      translateMain('auto.main.ipc.diagnostics.uploadConfirm.cancel', 'Cancel')
    ],
    defaultId: 1,
    cancelId: 1,
    title: translateMain(
      'auto.main.ipc.diagnostics.uploadConfirm.title',
      'Send this file to support?'
    ),
    message: translateMain(
      'auto.main.ipc.diagnostics.uploadConfirm.message',
      'This uploads the redacted app diagnostics file you reviewed.'
    ),
    detail: translateMain(
      'auto.main.ipc.diagnostics.uploadConfirm.detail',
      'Diagnostic ID: {{id}}\nDiagnostic records: {{records}}\nSize: {{sizeKb}} KB',
      {
        id: bundle.bundleSubmissionId,
        records: bundle.spanCount,
        sizeKb: Math.round(bundle.bytes / 1024)
      }
    )
  })
  return result.response === 0
}

export function registerDiagnosticsHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('diagnostics:getStatus', (): DiagnosticsStatus => {
    return getDiagnosticsStatus()
  })

  ipc.handle(
    'diagnostics:collectBundle',
    async (_event, lookbackMinutesIn: unknown): Promise<DiagnosticsBundlePreview> => {
      // Enforce consent in main; hiding renderer controls is insufficient.
      const status = getDiagnosticsStatus()
      if (!status.bundleEnabled) {
        throw diagnosticsBundleFailure('creatingDisabled')
      }
      // Validate untyped IPC input before applying the default lookback.
      const lookbackMinutes =
        typeof lookbackMinutesIn === 'number' && Number.isFinite(lookbackMinutesIn)
          ? Math.max(1, Math.min(30 * 24 * 60, Math.floor(lookbackMinutesIn)))
          : undefined
      const bundle = await collectDiagnosticBundle({
        appVersion: app.getVersion(),
        platform: osPlatform(),
        arch: osArch(),
        osRelease: osRelease(),
        orcaChannel: resolveDiagnosticOrcaChannel(),
        ...(lookbackMinutes !== undefined ? { lookbackMinutes } : {})
      })
      rememberBundle(bundle)
      return toBundlePreview(bundle)
    }
  )

  ipc.handle(
    'diagnostics:uploadBundle',
    async (_event, bundleSubmissionId: unknown): Promise<UploadBundleIpcResult> => {
      // Accept only main-retained payload IDs, never renderer-supplied bytes.
      const pendingForConfirmation = getPendingBundleForUpload(bundleSubmissionId)
      // Recheck consent in case it changed after collection.
      if (!getDiagnosticsStatus().bundleEnabled) {
        throw diagnosticsBundleFailure('sendingDisabled')
      }
      const confirmed = await confirmBundleUpload(pendingForConfirmation.bundle)
      if (!confirmed) {
        return { canceled: true }
      }
      // Revalidate after the dialog: payloads can be discarded or consent revoked while it is open.
      const { bundle, payload } = getPendingBundleForUpload(bundleSubmissionId)
      if (!getDiagnosticsStatus().bundleEnabled) {
        throw diagnosticsBundleFailure('sendingDisabled')
      }
      const tokenEndpoint = resolveDiagnosticTokenEndpoint()
      if (!tokenEndpoint) {
        throw diagnosticsBundleFailure('sendingNotConfigured')
      }
      const result = await uploadDiagnosticBundle({
        tokenEndpoint,
        payload,
        bundleSubmissionId: bundle.bundleSubmissionId
      })
      const uploadedPending = pendingBundles.get(bundle.bundleSubmissionId)
      if (uploadedPending) {
        deletePendingBundle(bundle.bundleSubmissionId)
      }
      return result
    }
  )

  ipc.handle('diagnostics:openBundlePreview', async (_event, bundleSubmissionId: unknown) => {
    const pending = getPendingPreviewBundle(bundleSubmissionId)
    if (pending.previewOpenAwaitingRetry) {
      pending.previewOpenAwaitingRetry = false
      pending.previewOpenAcknowledgedAttempt = pending.previewOpenAttempt
      return
    }
    const attempt = ++pending.previewOpenAttempt
    let replyPending = true
    const pendingReference = new WeakRef(pending)
    const pendingId = pending.bundle.bundleSubmissionId
    const markOpened = (): void => {
      // A detached opener must not retain or credit a discarded preview.
      const current = pendingReference.deref()
      if (current && pendingBundles.get(pendingId) === current) {
        current.previewOpened = true
        if (replyPending) {
          current.previewOpenAcknowledgedAttempt = Math.max(
            current.previewOpenAcknowledgedAttempt,
            attempt
          )
          current.previewOpenAwaitingRetry = false
        } else if (attempt > current.previewOpenAcknowledgedAttempt) {
          current.previewOpenAwaitingRetry = true
        }
      }
    }
    const errorMessage = await openPathWithSystemDefault(pending.previewFilePath, markOpened)
    replyPending = false
    if (errorMessage) {
      throw diagnosticsBundleFailure('previewOpenFailed')
    }
  })

  ipc.handle('diagnostics:discardBundlePreview', (_event, bundleSubmissionId: unknown) => {
    discardPendingBundle(bundleSubmissionId)
  })

  ipc.handle('diagnostics:deleteBundle', async (_event, ticketId: unknown): Promise<void> => {
    if (!isTicketId(ticketId)) {
      throw new Error('ticketId has invalid format')
    }
    const tokenEndpoint = resolveDiagnosticTokenEndpoint()
    if (!tokenEndpoint) {
      throw diagnosticsBundleFailure('deleteNotConfigured')
    }
    await deleteDiagnosticBundle({ tokenEndpoint, ticketId })
  })
}
