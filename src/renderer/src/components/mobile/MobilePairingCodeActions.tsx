import type { Ref } from 'react'
import { Check, CircleAlert, Copy, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../ui/button'

export function MobilePairingCodeActions({
  copyButtonRef,
  pairingUrl,
  loading,
  hasQr,
  pairingQrError,
  canRegenerate,
  onRegenerate
}: {
  copyButtonRef: Ref<HTMLButtonElement>
  pairingUrl: string | null
  loading: boolean
  hasQr: boolean
  pairingQrError: boolean
  canRegenerate: boolean
  /** Null while a Relay failure is shown; its notice has the retry. */
  onRegenerate: (() => void) | null
}): React.JSX.Element {
  const t = useTranslate()
  const { copyText, status: copyStatus } = useClipboardTextCopyFeedback(pairingUrl ?? '', {
    onCopyError: (error) => {
      console.error('writeClipboardText failed', error)
      toast.error(t('auto.components.mobile.MobilePage.6a66e38943', 'Failed to copy pairing code'))
    }
  })
  const CopyIcon = copyStatus === 'copied' ? Check : Copy
  const copyPairingCode = async (): Promise<void> => {
    if (!(await copyText())) {
      return
    }
    toast.success(t('auto.components.mobile.MobilePage.3c1f7168bb', 'Pairing code copied'), {
      description: t(
        'auto.components.mobile.MobileHero.pasteOnPhone',
        'In Orca Mobile, tap “Paste code”.'
      )
    })
  }

  return (
    <div className="mp-pairing-actions">
      {pairingQrError ? (
        <p
          className="flex w-full min-w-0 items-start gap-1.5 text-xs text-destructive"
          role="alert"
        >
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0">
            {t(
              'auto.components.mobile.MobileHero.pairingQrError',
              'This pairing code couldn’t be rendered as a QR code. Copy it into Orca Mobile instead.'
            )}
          </span>
        </p>
      ) : null}
      <Button
        ref={copyButtonRef}
        type="button"
        variant="link-quiet-muted"
        size="inlineInherit"
        className="whitespace-normal text-start"
        onClick={() => void copyPairingCode()}
        disabled={!pairingUrl || loading}
      >
        <CopyIcon className="size-[14px]" />
        {t('auto.components.mobile.MobileHero.010dddcf27', 'Copy pairing code')}
      </Button>
      {onRegenerate ? (
        <Button
          type="button"
          variant="link-quiet-muted"
          size="inlineInherit"
          className="whitespace-normal text-start"
          onClick={onRegenerate}
          disabled={loading || !canRegenerate}
        >
          <RefreshCw className="size-[14px]" />
          {loading
            ? t('auto.components.mobile.MobileHero.65b3f2e8bc', 'Generating…')
            : hasQr
              ? t('auto.components.mobile.MobileHero.e59a252eca', 'Regenerate code')
              : t('auto.components.mobile.MobileHero.a6cffbbb0b', 'Generate code')}
        </Button>
      ) : null}
    </div>
  )
}
