import type { CSSProperties } from 'react'
import type { DeviceFrameLayout } from './emulator-device-frame-layout'

const TITANIUM = 'var(--emulator-watch-titanium)'
const TITANIUM_EDGE = 'var(--emulator-watch-titanium-edge)'
const TITANIUM_LIP = 'var(--emulator-watch-titanium-lip)'

export const titaniumCapStyle = (knurled: boolean): CSSProperties => ({
  background: knurled
    ? `repeating-linear-gradient(to bottom, ${TITANIUM_LIP} 0 1.5px, ${TITANIUM_EDGE} 1.5px 3px)`
    : TITANIUM,
  boxShadow: `inset 0 0 0 1px ${TITANIUM_EDGE}`
})

/** Body color and the glass rim drawn inside the shell, under the screen. */
export function WatchCaseFace({ layout }: { layout: DeviceFrameLayout }) {
  const titanium = layout.profile.finish === 'titanium'
  const { glass } = layout
  const lip = layout.screenShortSide * 0.04
  return (
    <>
      {titanium ? (
        <span
          aria-hidden="true"
          className="absolute inset-0"
          style={{
            borderRadius: 'inherit',
            background: TITANIUM,
            // The case's outer chamfer reads darker than the flat lip around the glass.
            boxShadow: `inset 0 0 ${layout.screenShortSide * 0.045}px ${TITANIUM_EDGE}`
          }}
        />
      ) : null}
      {glass ? (
        <span
          aria-hidden="true"
          className="absolute bg-black"
          style={{
            inset: `${glass.inset}px`,
            borderRadius: `${glass.radius}px`,
            boxShadow: titanium ? `0 0 0 ${lip}px ${TITANIUM_LIP}` : undefined
          }}
        />
      ) : null}
    </>
  )
}

/** The raised block on the case's right edge that shields the crown and side button. */
export function WatchCaseGuard({ layout }: { layout: DeviceFrameLayout }) {
  const { guard } = layout.profile
  if (!guard) {
    return null
  }
  const depth = layout.screenShortSide * guard.depth
  // Tuck under the body so the block reads as part of the case.
  const overlap = layout.bezel / 2
  const height = layout.shellHeight * guard.length
  const titanium = layout.profile.finish === 'titanium'
  return (
    <span
      aria-hidden="true"
      className={titanium ? 'absolute' : 'absolute bg-black'}
      style={{
        left: `${layout.hardwareOutset + layout.shellWidth - overlap}px`,
        top: `${layout.shellHeight * guard.center - height / 2}px`,
        width: `${overlap + depth}px`,
        height: `${height}px`,
        borderRadius: `0 ${depth}px ${depth}px 0`,
        background: titanium ? TITANIUM : undefined,
        boxShadow: titanium ? `inset -1px 0 ${depth / 2}px ${TITANIUM_EDGE}` : undefined
      }}
    />
  )
}
