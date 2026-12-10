import React, { useEffect, useState } from 'react'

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
export function BotTelegramQrFrame({
  value,
  label
}: {
  value: string | null
  label: string
}): React.JSX.Element {
  const [matrix, setMatrix] = useState<QrMatrix | null>(null)
  useEffect(() => {
    if (!value) {
      setMatrix(null)
      return undefined
    }
    let active = true
    const failed = (): undefined => undefined // placeholder stays; the link below still works
    void createQrMatrix(value).then((next) => active && setMatrix(next), failed)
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
      ) : (
        <div className="size-[134px] animate-pulse rounded bg-black/5" aria-hidden />
      )}
    </div>
  )
}
