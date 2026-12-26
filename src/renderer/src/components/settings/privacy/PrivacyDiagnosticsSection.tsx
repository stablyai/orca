import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { FileText } from 'lucide-react'
import type {
  DiagnosticsBundlePayload,
  DiagnosticsStatusPayload
} from '../../../../../preload/api/diagnostics/telemetry-api'
import { Label } from '../../ui/label'
import {
  getDiagnosticBundleDescription,
  PrivacyDiagnosticBundleControls
} from './PrivacyDiagnosticBundleControls'
import { useStatusAnnouncement } from '@/hooks/use-status-announcement'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { diagnosticsErrorText } from './diagnostics-bundle-error-copy'
import { PRIVACY_SETTING_ANCHORS } from './privacy-search'
import {
  ThisComputerScopeLabel,
  usePickedSettingsHostName
} from '../host-scope/setting-scope-label'

export function PrivacyDiagnosticsSection(): React.JSX.Element {
  const t = useTranslate()
  const pickedHost = usePickedSettingsHostName()
  const { announce, statusRegion, clear } = useStatusAnnouncement()
  const {
    announce: confirmRemoval,
    clear: clearRemoval,
    statusRegion: removalStatus
  } = useStatusAnnouncement(4000, 'block text-xs text-status-success')
  const [status, setStatus] = useState<DiagnosticsStatusPayload | null>(null)
  const [bundle, setBundle] = useState<DiagnosticsBundlePayload | null>(null)
  const [previewOpened, setPreviewOpened] = useState(false)
  const [ticketId, setTicketId] = useState<string | null>(null)
  const [collecting, setCollecting] = useState(false)
  const [openingPreview, setOpeningPreview] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [deletingTicket, setDeletingTicket] = useState(false)
  const mountedRef = useRef(true)
  const activeBundleSubmissionIdRef = useRef<string | null>(null)

  const refreshStatus = useCallback(async (): Promise<void> => {
    try {
      const next = await window.api.diagnostics.getStatus()
      if (mountedRef.current) {
        setStatus(next)
      }
    } catch {
      /* Show N/A while IPC is unavailable. */
    }
  }, [])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (activeBundleSubmissionIdRef.current) {
        void window.api.diagnostics
          .discardBundlePreview(activeBundleSubmissionIdRef.current)
          .catch(() => console.warn('Could not discard diagnostics preview on close'))
      }
    }
  }, [])

  const handleCollectBundle = useCallback(async (): Promise<void> => {
    clearRemoval()
    setCollecting(true)
    try {
      const nextBundle = await window.api.diagnostics.collectBundle()
      if (!mountedRef.current) {
        await window.api.diagnostics.discardBundlePreview(nextBundle.bundleSubmissionId)
        return
      }
      // Update retained preview IDs at mutation sites; unmount cleanup can precede passive ref mirrors.
      activeBundleSubmissionIdRef.current = nextBundle.bundleSubmissionId
      setBundle(nextBundle)
      setPreviewOpened(false)
      setTicketId(null)
      announce(
        translate(
          'auto.components.settings.PrivacyDiagnosticsSection.a2b3505c77',
          'Review file created'
        )
      )
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          diagnosticsErrorText(
            error,
            translate('settings.diagnostics.errors.createFailed', 'Could not create review file')
          )
        )
      }
    } finally {
      if (mountedRef.current) {
        setCollecting(false)
      }
    }
  }, [announce, clearRemoval])

  const handleOpenPreview = useCallback(async (): Promise<void> => {
    if (!bundle) {
      return
    }
    setOpeningPreview(true)
    try {
      await window.api.diagnostics.openBundlePreview(bundle.bundleSubmissionId)
      if (!mountedRef.current) {
        return
      }
      setPreviewOpened(true)
      announce(
        translate(
          'auto.components.settings.PrivacyDiagnosticsSection.db3228e01a',
          'Review file opened'
        )
      )
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          diagnosticsErrorText(
            error,
            translate('settings.diagnostics.errors.openFailed', 'Could not open review file')
          )
        )
      }
    } finally {
      if (mountedRef.current) {
        setOpeningPreview(false)
      }
    }
  }, [announce, bundle])

  const handleUploadBundle = useCallback(async (): Promise<void> => {
    if (!bundle) {
      return
    }
    setUploading(true)
    try {
      const upload = await window.api.diagnostics.uploadBundle(bundle.bundleSubmissionId)
      if (!mountedRef.current) {
        return
      }
      if ('canceled' in upload) {
        return
      }
      activeBundleSubmissionIdRef.current = null
      setBundle(null)
      setPreviewOpened(false)
      setTicketId(upload.ticketId)
      announce(
        translate(
          'auto.components.settings.PrivacyDiagnosticsSection.49fc6c80e8',
          'Diagnostics sent'
        )
      )
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          diagnosticsErrorText(
            error,
            translate('settings.diagnostics.errors.sendFailed', 'Could not send diagnostics')
          )
        )
      }
    } finally {
      if (mountedRef.current) {
        setUploading(false)
      }
    }
  }, [announce, bundle])

  const handleDiscardBundle = useCallback(async (): Promise<void> => {
    if (!bundle) {
      return
    }
    setDiscarding(true)
    try {
      await window.api.diagnostics.discardBundlePreview(bundle.bundleSubmissionId)
      if (!mountedRef.current) {
        return
      }
      activeBundleSubmissionIdRef.current = null
      setBundle(null)
      setPreviewOpened(false)
      clear()
      confirmRemoval(
        translate(
          'auto.components.settings.PrivacyDiagnosticsSection.860bca9ec9',
          'Review file discarded'
        )
      )
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          diagnosticsErrorText(
            error,
            translate('settings.diagnostics.errors.discardFailed', 'Could not discard review file')
          )
        )
      }
    } finally {
      if (mountedRef.current) {
        setDiscarding(false)
      }
    }
  }, [bundle, clear, confirmRemoval])

  const handleDeleteUploadedBundle = useCallback(async (): Promise<void> => {
    if (!ticketId) {
      return
    }
    setDeletingTicket(true)
    try {
      await window.api.diagnostics.deleteBundle(ticketId)
      if (!mountedRef.current) {
        return
      }
      setTicketId(null)
      clear()
      confirmRemoval(
        translate(
          'auto.components.settings.PrivacyDiagnosticsSection.c18cbe45df',
          'Sent diagnostics deleted'
        )
      )
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          diagnosticsErrorText(
            error,
            translate(
              'settings.diagnostics.errors.deleteFailed',
              'Could not delete sent diagnostics'
            )
          )
        )
      }
    } finally {
      if (mountedRef.current) {
        setDeletingTicket(false)
      }
    }
  }, [ticketId, clear, confirmRemoval])

  return (
    <>
      {status?.disabledReason ? (
        <DiagnosticsDisabledStateNote reason={status.disabledReason} />
      ) : null}
      <PrivacyDiagnosticsRow
        icon={<FileText className="size-4" />}
        title={t(
          'auto.components.settings.PrivacyDiagnosticsSection.af2fc82cde',
          'Send app diagnostics to support'
        )}
        description={
          <>
            {getDiagnosticBundleDescription({ bundle, previewOpened, ticketId }, t)}
            {pickedHost === null ? null : (
              <span className="block">
                {t(
                  'components.settings.hostScope.diagnosticsThisComputer',
                  'The file covers Orca on this computer, not on {{host}}.',
                  { host: pickedHost }
                )}
              </span>
            )}
            {removalStatus}
          </>
        }
      >
        <PrivacyDiagnosticBundleControls
          status={status}
          bundle={bundle}
          previewOpened={previewOpened}
          ticketId={ticketId}
          collecting={collecting}
          openingPreview={openingPreview}
          uploading={uploading}
          discarding={discarding}
          deletingTicket={deletingTicket}
          onCollect={handleCollectBundle}
          onOpenPreview={handleOpenPreview}
          onUpload={handleUploadBundle}
          onDiscard={handleDiscardBundle}
          onDeleteUploadedBundle={handleDeleteUploadedBundle}
          onDismissTicket={() => setTicketId(null)}
        />
        {statusRegion}
      </PrivacyDiagnosticsRow>
    </>
  )
}

function DiagnosticsDisabledStateNote({
  reason
}: {
  reason: NonNullable<DiagnosticsStatusPayload['disabledReason']>
}): React.JSX.Element {
  const t = useTranslate()
  const message =
    reason === 'do_not_track'
      ? t(
          'auto.components.settings.PrivacyDiagnosticsRows.5a7cbe069a',
          'DO_NOT_TRACK=1 is set — creating and sending diagnostic files is disabled.'
        )
      : reason === 'orca_telemetry_disabled'
        ? t(
            'auto.components.settings.PrivacyDiagnosticsRows.63d03261d1',
            'ORCA_TELEMETRY_DISABLED=1 is set — creating and sending diagnostic files is disabled.'
          )
        : reason === 'orca_diagnostics_disabled'
          ? t(
              'auto.components.settings.PrivacyDiagnosticsRows.d37e92a06b',
              'ORCA_DIAGNOSTICS_DISABLED=1 is set — app diagnostics are off.'
            )
          : reason === 'ci'
            ? t(
                'auto.components.settings.PrivacyDiagnosticsRows.5ebb31e1fb',
                'Running in CI — diagnostics are off.'
              )
            : t(
                'auto.components.settings.PrivacyDiagnosticsRows.e27c8d45bf',
                'Diagnostics are disabled by an environment variable.'
              )

  return (
    <div className="rounded border border-dashed border-border/60 bg-card/30 px-3 py-2 text-xs text-muted-foreground">
      {message}
    </div>
  )
}

function PrivacyDiagnosticsRow({
  icon,
  title,
  description,
  children
}: {
  icon: React.ReactNode
  title: string
  description: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      id={PRIVACY_SETTING_ANCHORS.diagnostics}
      data-settings-row=""
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2"
    >
      <div className="flex min-w-0 grow basis-56 items-start gap-2.5">
        <div className="mt-0.5 text-muted-foreground">{icon}</div>
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Label className="text-sm">{title}</Label>
            <ThisComputerScopeLabel />
          </div>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
      </div>
      <div className="flex max-w-full flex-wrap items-center gap-2">{children}</div>
    </div>
  )
}
