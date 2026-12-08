import React, { useEffect, useState } from 'react'

type QrMatrix = { size: number; path: string }

/** Crisp 136x136 QR code on a fixed white quiet zone; lazy-loads qrcode so startup pays zero cost. */
export function BotLarkQrFrame({
  value,
  label
}: {
  value: string
  label: string
}): React.JSX.Element {
  const [matrix, setMatrix] = useState<QrMatrix | null>(null)

  useEffect(() => {
    let active = true
    void import('qrcode').then((mod) => {
      if (!active) {
        return
      }
      const qr = mod.default.create(value, { errorCorrectionLevel: 'M' })
      const size = qr.modules.size
      const commands: string[] = []
      for (let row = 0; row < size; row += 1) {
        for (let col = 0; col < size; col += 1) {
          if (qr.modules.get(row, col)) {
            commands.push(`M${col} ${row}h1v1h-1z`)
          }
        }
      }
      setMatrix({ size, path: commands.join('') })
    })
    return () => {
      active = false
    }
  }, [value])

  return (
    <div className="flex size-[136px] shrink-0 items-center justify-center rounded-lg border border-border bg-white p-2 text-black">
      {matrix ? (
        <svg
          width="118"
          height="118"
          viewBox={`0 0 ${matrix.size} ${matrix.size}`}
          fill="currentColor"
          shapeRendering="crispEdges"
          role="img"
          aria-label={label}
        >
          <path d={matrix.path} />
        </svg>
      ) : null}
    </div>
  )
}
