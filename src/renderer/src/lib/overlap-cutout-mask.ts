import type React from 'react'

type Circle = { x: number; y: number; size: number }

/** Cuts a clear gap where later circles overlap this one, so the gap shows whatever is behind it. */
export function overlapCutoutMask(
  self: Pick<Circle, 'x' | 'y'>,
  above: readonly Circle[],
  gap: number,
  unit?: string
): Pick<React.CSSProperties, 'maskImage' | 'maskComposite'> {
  const at = (value: number) => (unit ? `calc(${value} * ${unit})` : `${value}px`)
  const cuts = above.map((other) => {
    const r = other.size / 2 + gap
    const cx = other.x + other.size / 2 - self.x
    const cy = other.y + other.size / 2 - self.y
    const edge = unit ? `calc(${r} * ${unit} + 0.5px)` : `${r + 0.5}px`
    return `radial-gradient(circle at ${at(cx)} ${at(cy)}, transparent ${at(r)}, #000 ${edge})`
  })
  return {
    maskImage: cuts.length > 0 ? cuts.join(', ') : undefined,
    maskComposite: cuts.length > 1 ? 'intersect' : undefined
  }
}
