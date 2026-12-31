import { useState } from 'react'
import { toast } from 'sonner'
import { Check, Clipboard, Eye, FileText, Loader2, Trash2, UploadCloud, X } from 'lucide-react'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import type {
  DiagnosticsBundlePayload,
  DiagnosticsStatusPayload
} from '../../../../../preload/api/diagnostics/telemetry-api'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export function PrivacyDiagnosticBundleControls({
  status,
  bundle,
  previewOpened,
  ticketId,
  collecting,
  openingPreview,
  uploading,
  discarding,
  deletingTicket,
  onCollect,
  onOpenPreview,
  onUpload,
  onDiscard,
  onDeleteUploadedBundle,
  onDismissTicket
}: {
  readonly status: DiagnosticsStatusPayload | null
  readonly bundle: DiagnosticsBundlePayload | null
  readonly previewOpened: boolean
  readonly ticketId: string | null
  readonly collecting: boolean
  readonly openingPreview: boolean
  readonly uploading: boolean
  readonly discarding: boolean
  readonly deletingTicket: boolean
  readonly onCollect: () => Promise<void>
  readonly onOpenPreview: () => Promise<void>
  readonly onUpload: () => Promise<void>
  readonly onDiscard: () => Promise<void>
  readonly onDeleteUploadedBundle: () => Promise<void>
  readonly onDismissTicket: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [copyingTicket, setCopyingTicket] = useState(false)
  const { copyText, status: copyStatus } = useClipboardTextCopyFeedback(ticketId ?? '', {
    onCopyError: () =>
      toast.error(
        t(
          'auto.components.settings.PrivacyDiagnosticsSection.7a4944595b',
          'Could not copy reference ID'
        )
      )
  })
  if (ticketId) {
    return (
      <>
        <Button
          variant="outline"
          size="sm"
          disabled={copyingTicket}
          onClick={() => {
            setCopyingTicket(true)
            void copyText().finally(() => setCopyingTicket(false))
          }}
        >
          <ActionIcon
            busy={copyingTicket}
            icon={
              copyStatus === 'copied' ? (
                <Check className="size-3.5" />
              ) : (
                <Clipboard className="size-3.5" />
              )
            }
          />
          {t(
            'auto.components.settings.PrivacyDiagnosticBundleControls.2801d4ce22',
            'Copy reference ID'
          )}
        </Button>
        <span role="status" className="sr-only">
          {copyStatus === 'copied' &&
            t(
              'auto.components.settings.PrivacyDiagnosticsSection.13eb2c65a1',
              'Reference ID copied'
            )}
        </span>
        <Button
          variant="destructive"
          size="sm"
          disabled={deletingTicket}
          onClick={() => void onDeleteUploadedBundle()}
        >
          <ActionIcon busy={deletingTicket} icon={<Trash2 className="size-3.5" />} />
          {t(
            'auto.components.settings.PrivacyDiagnosticBundleControls.7f14a1733c',
            'Delete sent file'
          )}
        </Button>
        <Button variant="ghost" size="sm" disabled={deletingTicket} onClick={onDismissTicket}>
          <Check className="size-3.5" />
          {t('auto.components.settings.PrivacyDiagnosticBundleControls.2ae9a6b63e', 'Done')}
        </Button>
      </>
    )
  }

  if (bundle) {
    const sendDisabled = !previewOpened || uploading
    const sendBlockedReason = previewOpened
      ? undefined
      : t(
          'auto.components.settings.PrivacyDiagnosticBundleControls.d8be621237',
          'Open the review file first.'
        )
    return (
      <>
        <Button
          variant="outline"
          size="sm"
          disabled={openingPreview}
          onClick={() => void onOpenPreview()}
        >
          <ActionIcon busy={openingPreview} icon={<Eye className="size-3.5" />} />
          {t(
            'auto.components.settings.PrivacyDiagnosticBundleControls.798b6f0be5',
            'Open review file'
          )}
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            {/* Disabled buttons drop pointer events and focus, so the wrapper carries the tooltip. */}
            <span
              className={cn(
                'inline-flex rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                sendDisabled && 'cursor-not-allowed'
              )}
              tabIndex={sendBlockedReason ? 0 : undefined}
              aria-disabled={sendDisabled || undefined}
            >
              <Button
                size="sm"
                aria-description={sendBlockedReason}
                disabled={sendDisabled}
                onClick={() => void onUpload()}
              >
                <ActionIcon busy={uploading} icon={<UploadCloud className="size-3.5" />} />
                {t(
                  'auto.components.settings.PrivacyDiagnosticBundleControls.aca2c8a367',
                  'Send to support'
                )}
              </Button>
            </span>
          </TooltipTrigger>
          {sendBlockedReason ? (
            <TooltipContent side="bottom" sideOffset={4}>
              {sendBlockedReason}
            </TooltipContent>
          ) : null}
        </Tooltip>
        <Button variant="ghost" size="sm" disabled={discarding} onClick={() => void onDiscard()}>
          <ActionIcon busy={discarding} icon={<X className="size-3.5" />} />
          {t('auto.components.settings.PrivacyDiagnosticBundleControls.a5acaffdb6', 'Discard')}
        </Button>
      </>
    )
  }

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={!status?.bundleEnabled || collecting}
      onClick={() => void onCollect()}
    >
      <ActionIcon busy={collecting} icon={<FileText className="size-3.5" />} />
      {t(
        'auto.components.settings.PrivacyDiagnosticBundleControls.dc8404a930',
        'Create diagnostic file'
      )}
    </Button>
  )
}

export function getDiagnosticBundleDescription(
  {
    bundle,
    previewOpened,
    ticketId
  }: {
    readonly bundle: DiagnosticsBundlePayload | null
    readonly previewOpened: boolean
    readonly ticketId: string | null
  },
  t: Translate = translate
): string {
  if (ticketId) {
    return t(
      'auto.components.settings.PrivacyDiagnosticBundleControls.61676df223',
      'Diagnostics sent. Share this reference ID with support: {{value0}}.',
      { value0: ticketId }
    )
  }
  if (bundle) {
    const size = formatBytes(bundle.bytes)
    if (previewOpened) {
      return t(
        'auto.components.settings.PrivacyDiagnosticBundleControls.fd7b3891af',
        'You opened the review file ({{value0}}). Send that file to support, or discard it.',
        { value0: size }
      )
    }
    return t(
      'auto.components.settings.PrivacyDiagnosticBundleControls.62340d4439',
      'Your review file is ready ({{value0}}). Open it to see what would be sent, then choose whether to send it to support.',
      { value0: size }
    )
  }
  return t(
    'auto.components.settings.PrivacyDiagnosticBundleControls.19ec5e29b3',
    'Review a redacted file of recent activity and errors. Nothing uploads until you choose to send it.'
  )
}

function ActionIcon({ busy, icon }: { readonly busy: boolean; readonly icon: React.ReactNode }) {
  return busy ? <Loader2 className="size-3.5 animate-spin" /> : icon
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  const kilobytes = Math.round(bytes / 1024)
  return kilobytes < 1024 ? `${kilobytes} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
