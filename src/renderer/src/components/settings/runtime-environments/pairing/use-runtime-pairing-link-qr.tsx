import { useId, useState } from 'react'
import { QrCode } from 'lucide-react'
import { Button } from '../../../ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { encodePairingQrDataUrl } from '@/lib/remote-pairing/pairing-qr-data-url'

type RevealedQr = {
  url: string
  qr?: { qrDataUrl: string | null; qrSize: number | null }
}

/** On-request QR for a generated link; it carries the same credential as the link. */
export function useRuntimePairingLinkQr({
  url,
  label,
  allowed
}: {
  url: string
  label: string
  allowed: boolean
}): { toggle: React.ReactNode; panel: React.ReactNode } {
  const t = useTranslate()
  const panelId = useId()
  const [revealed, setRevealed] = useState<RevealedQr | null>(null)
  // Why: a new link or a local-only intent must not leave the previous QR on screen.
  if (revealed && (!allowed || revealed.url !== url)) {
    setRevealed(null)
  }
  const shown = allowed && revealed?.url === url
  const qr = shown ? revealed.qr : undefined

  const toggleQr = async (): Promise<void> => {
    if (shown) {
      setRevealed(null)
      return
    }
    setRevealed({ url })
    const encoded = await encodePairingQrDataUrl(url)
    setRevealed((current) => (current?.url === url ? { url, qr: encoded } : current))
  }

  if (!allowed) {
    return { toggle: null, panel: null }
  }

  const toggle = (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      aria-expanded={shown}
      aria-controls={qr ? panelId : undefined}
      aria-label={
        shown
          ? t(
              'auto.components.settings.RuntimePairingUrlGenerator.hideQrCode',
              'Hide QR code for {{label}}',
              { label }
            )
          : t(
              'auto.components.settings.RuntimePairingUrlGenerator.showQrCode',
              'Show QR code for {{label}}',
              { label }
            )
      }
      onClick={() => void toggleQr()}
    >
      <QrCode className="size-3.5" />
    </Button>
  )

  const panel = qr ? (
    <div
      id={panelId}
      className="flex justify-center rounded-md border border-border/60 bg-background/70 p-3"
    >
      {qr.qrDataUrl ? (
        <div className="rounded-lg border border-border/60 bg-white p-2">
          <img
            src={qr.qrDataUrl}
            alt={t(
              'auto.components.settings.RuntimePairingUrlGenerator.qrCodeAlt',
              'QR code for {{label}}',
              { label }
            )}
            className="block"
            draggable={false}
            style={{
              width: qr.qrSize ?? 192,
              height: qr.qrSize ?? 192,
              imageRendering: 'pixelated'
            }}
          />
        </div>
      ) : (
        <p role="alert" className="text-xs text-muted-foreground">
          {t(
            'auto.components.settings.RuntimePairingUrlGenerator.qrCodeUnavailable',
            'This link couldn’t be shown as a QR code. Copy it instead.'
          )}
        </p>
      )}
    </div>
  ) : null

  return { toggle, panel }
}
