import React, { useEffect, useState } from 'react'

type QrMatrix = { size: number; path: string }

async function createQrMatrix(value: string): Promise<QrMatrix> {
  const mod = await import('qrcode')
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
  return { size, path: commands.join('') }
}

/** Crisp 156x156 QR code on a fixed white quiet zone; lazy-loads qrcode so startup pays zero cost. */
export function BotLarkQrFrame({
  value,
  label
}: {
  value: string
  label: string
}): React.JSX.Element {
  const [generated, setGenerated] = useState<{ value: string; matrix: QrMatrix | null } | null>(
    null
  )
  const matrix = generated?.value === value ? generated.matrix : null

  useEffect(() => {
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
    <div className="flex size-[156px] shrink-0 items-center justify-center rounded-[10px] border border-border bg-white p-2.5 text-black">
      {matrix ? (
        <svg
          width="134"
          height="134"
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
