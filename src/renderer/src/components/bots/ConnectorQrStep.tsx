// @protected-copy: drawn inside the security-surface setup dialog
import React, { useEffect, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { DialogFooter } from '@/components/ui/dialog'
import { cn } from '@/lib/class-names'

type QrMatrix = { size: number; path: string }

async function createQrMatrix(value: string): Promise<QrMatrix> {
  const { default: qrLib } = await import('qrcode')
  const { modules } = qrLib.create(value, { errorCorrectionLevel: 'M' })
  const commands: string[] = []
  for (let row = 0; row < modules.size; row += 1) {
    for (let col = 0; col < modules.size; col += 1) {
      if (modules.get(row, col)) {
        commands.push(`M${col} ${row}h1v1h-1z`)
      }
    }
  }
  return { size: modules.size, path: commands.join('') }
}

/** Crisp 156x156 QR code on a white quiet zone; lazy-loads qrcode so startup pays zero cost. */
export function ConnectorQrFrame({
  value,
  label,
  inactive = false
}: {
  value: string | null
  label: string
  /** Expired or cancelled: dim and blur the dead QR so it is visibly unusable. */
  inactive?: boolean
}): React.JSX.Element {
  const [generated, setGenerated] = useState<{ value: string; matrix: QrMatrix | null } | null>(
    null
  )
  const matrix = value !== null && generated?.value === value ? generated.matrix : null

  useEffect(() => {
    if (!value) {
      return undefined
    }
    let active = true
    createQrMatrix(value)
      .then((next) => ({ value, matrix: next }))
      .catch(() => ({ value, matrix: null }))
      .then((next) => {
        if (active) {
          setGenerated(next)
        }
      })
    return () => {
      active = false
    }
  }, [value])

  return (
    <div
      data-qr-state={inactive ? 'inactive' : matrix ? 'ready' : 'loading'}
      className={cn(
        'flex size-[156px] shrink-0 items-center justify-center rounded-[10px] border border-border bg-white p-2.5 text-black transition-opacity',
        inactive && 'opacity-30'
      )}
    >
      {matrix ? (
        <svg
          width="134"
          height="134"
          viewBox={`0 0 ${matrix.size} ${matrix.size}`}
          fill="currentColor"
          shapeRendering="crispEdges"
          role="img"
          aria-label={label}
          className={inactive ? 'blur-[1.5px] select-none' : undefined}
        >
          <path d={matrix.path} />
        </svg>
      ) : (
        <div
          className={cn('size-[134px] rounded bg-black/5', !inactive && 'animate-pulse')}
          aria-hidden
        />
      )}
    </div>
  )
}

/** Shared QR setup step layout (QR frame, lead, status/retry, secondary path, Close + Open/Copy group). */
export function ConnectorQrStep({
  qrValue,
  qrLabel,
  inactive = false,
  lead,
  status,
  alternative,
  activeLink,
  openLabel,
  onOpenLink,
  copyLabel,
  closeLabel,
  onClose
}: {
  qrValue: string | null
  qrLabel: string
  inactive?: boolean
  lead: string
  status: React.ReactNode
  alternative?: { label: string; onClick: () => void; placement?: 'footer' }
  /** Empty when expired, cancelled, or loading: disables both Open and Copy. */
  activeLink: string
  openLabel: string
  onOpenLink: (url: string) => void
  copyLabel: string
  closeLabel: string
  onClose: () => void
}): React.JSX.Element {
  return (
    <>
      <div className="flex flex-col items-center gap-3.5 px-3 pt-1.5 pb-1 text-center">
        <ConnectorQrFrame value={qrValue} label={qrLabel} inactive={inactive} />
        <div className="flex max-w-[340px] flex-col items-center gap-1.5">
          <p className="text-[13px] leading-relaxed text-foreground/90">{lead}</p>
          {status}
          {alternative && alternative.placement !== 'footer' ? (
            <Button
              type="button"
              variant="link-underlined"
              size="inlineText"
              className="mt-2"
              onClick={alternative.onClick}
            >
              {alternative.label}
            </Button>
          ) : null}
        </div>
      </div>
      <DialogFooter className="sm:justify-between">
        {alternative?.placement === 'footer' ? (
          <Button
            type="button"
            variant="link-muted"
            size="inlineText"
            onClick={alternative.onClick}
          >
            {alternative.label}
          </Button>
        ) : null}
        <div
          className={
            alternative?.placement === 'footer' ? 'ml-auto flex items-center gap-2' : 'contents'
          }
        >
          <Button type="button" variant="ghost" onClick={onClose}>
            {closeLabel}
          </Button>
          <ButtonGroup>
            <Button
              type="button"
              variant="outline"
              disabled={!activeLink}
              onClick={() => activeLink && onOpenLink(activeLink)}
            >
              {openLabel}
              <ExternalLink className="size-3.5" />
            </Button>
            <CopyTextButton text={activeLink} label={copyLabel} variant="outline" size="icon" />
          </ButtonGroup>
        </div>
      </DialogFooter>
    </>
  )
}
