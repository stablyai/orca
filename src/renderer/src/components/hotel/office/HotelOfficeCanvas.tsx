import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react'
import type { HotelResident } from '../model/hotel-residents'
import type { HotelMailExchange } from '../model/hotel-mail'
import type { HotelOfficeLayout } from '../model/hotel-office-layout'
import { isoToWorld } from './hotel-pixels'
import { drawHotelFrame, HOTEL_FONT, type HotelCamera, type HotelHitBox } from './hotel-scene'
import { HotelMotion } from './hotel-motion'
import { HotelBubbleButtons, type HotelBubbleButtonsHandle } from './HotelBubbleButtons'
import { hotelOfficeShapeKey, officeBounds } from './hotel-static-layer'
import { useHotelCanvasCursor } from './use-hotel-canvas-cursor'
import { hotelResidentsInView } from './hotel-canvas-keys'

/** Zooming out stops here, or at the zoom that fits the whole office if that is smaller. */
const MIN_SCALE = 0.5
const MAX_SCALE = 6
const FIT_MARGIN = 0.94
const DRAG_THRESHOLD_PX = 4
/** Width the resident card covers at the right edge, with its margin. */
const CARD_SPACE = 324

export type HotelOfficeHandle = {
  fit: () => void
  focus: (key: string) => void
  zoomBy: (factor: number) => void
}

type Props = {
  layout: HotelOfficeLayout
  residents: readonly HotelResident[]
  exchanges: readonly HotelMailExchange[]
  reducedMotion: boolean
  /** False while the tab is hidden: no frames are drawn and nothing animates. */
  running: boolean
  selectedKey: string | null
  matches: ReadonlySet<string> | null
  onSelect: (key: string | null) => void
  /** The keyboard cursor moved to a resident, or left the canvas (null). */
  onCursor: (key: string | null) => void
  /** Id of the visible caption that names the cursor's resident. */
  captionId: string
  /** A live exchange's mail bubble was clicked. */
  onSelectExchange: (id: string) => void
  exchangeLabel: (exchange: HotelMailExchange) => string
  label: string
}

function fitScale(layout: HotelOfficeLayout, width: number, height: number): number {
  const bounds = officeBounds(layout)
  return Math.min(width / bounds.w, height / bounds.h) * FIT_MARGIN
}

export const HotelOfficeCanvas = forwardRef<HotelOfficeHandle, Props>(
  function HotelOfficeCanvas(props, ref): React.JSX.Element {
    const canvasRef = useRef<HTMLCanvasElement>(null)
    const wrapRef = useRef<HTMLDivElement>(null)
    // Read by the frame loop and handlers; committed before any effect below reads it.
    const propsRef = useRef(props)
    useLayoutEffect(() => {
      propsRef.current = props
    })
    const cameraRef = useRef<HotelCamera>({ scale: 2, ox: 0, oy: 0 })
    const sizeRef = useRef({ width: 0, height: 0, dpr: 1 })
    const userMovedRef = useRef(false)
    const hitBoxesRef = useRef<HotelHitBox[]>([])
    const bubblesRef = useRef<HotelBubbleButtonsHandle>(null)
    const hoveredRef = useRef<string | null>(null)
    const motionRef = useRef(new HotelMotion())
    const dirtyRef = useRef(true)
    const frameRef = useRef<number | null>(null)

    // Fit re-runs when the office's shape changes, not when someone moves.
    const shapeKey = hotelOfficeShapeKey(props.layout)

    // However many projects there are, zooming out can always reach the view that fits them all.
    const clampScale = (scale: number): number => {
      const { width, height } = sizeRef.current
      const floor = Math.min(MIN_SCALE, fitScale(propsRef.current.layout, width, height))
      return Math.min(MAX_SCALE, Math.max(floor, scale))
    }

    const fit = (): void => {
      const { width, height } = sizeRef.current
      if (width === 0 || height === 0) {
        return
      }
      const bounds = officeBounds(propsRef.current.layout)
      const scale = clampScale(fitScale(propsRef.current.layout, width, height))
      cameraRef.current = {
        scale,
        ox: (width - bounds.w * scale) / 2 - bounds.x * scale,
        oy: (height - bounds.h * scale) / 2 - bounds.y * scale
      }
      dirtyRef.current = true
    }

    const zoomAround = (factor: number, sx: number, sy: number): void => {
      const camera = cameraRef.current
      const scale = clampScale(camera.scale * factor)
      const ratio = scale / camera.scale
      cameraRef.current = {
        scale,
        ox: sx - (sx - camera.ox) * ratio,
        oy: sy - (sy - camera.oy) * ratio
      }
      userMovedRef.current = true
      dirtyRef.current = true
    }

    useImperativeHandle(ref, () => ({
      fit: () => {
        userMovedRef.current = false
        fit()
      },
      focus: (key: string) => {
        const station = propsRef.current.layout.stations.get(key)
        if (!station) {
          return
        }
        const point = isoToWorld(station.tx + 0.5, station.ty + 0.5)
        const { width, height } = sizeRef.current
        const scale = Math.max(cameraRef.current.scale, 2.5)
        // Centre in the part of the office the details card leaves visible.
        const visibleWidth = width > CARD_SPACE * 2 ? width - CARD_SPACE : width
        cameraRef.current = {
          scale,
          ox: visibleWidth / 2 - point.x * scale,
          oy: height / 2 - (point.y - 14) * scale
        }
        userMovedRef.current = true
        dirtyRef.current = true
      },
      zoomBy: (factor: number) => {
        const { width, height } = sizeRef.current
        zoomAround(factor, width / 2, height / 2)
      }
    }))

    // Size the canvas to its box at device resolution.
    useEffect(() => {
      const wrap = wrapRef.current
      const canvas = canvasRef.current
      if (!wrap || !canvas) {
        return
      }
      const observer = new ResizeObserver(() => {
        const rect = wrap.getBoundingClientRect()
        const dpr = window.devicePixelRatio || 1
        sizeRef.current = { width: rect.width, height: rect.height, dpr }
        canvas.width = Math.max(1, Math.round(rect.width * dpr))
        canvas.height = Math.max(1, Math.round(rect.height * dpr))
        if (!userMovedRef.current) {
          fit()
        }
        dirtyRef.current = true
      })
      observer.observe(wrap)
      return () => observer.disconnect()
    }, [])

    // Until someone pans or zooms, the view keeps everyone in frame as the office grows.
    useEffect(() => {
      if (!userMovedRef.current) {
        fit()
      }
      dirtyRef.current = true
    }, [shapeKey])

    useEffect(() => {
      dirtyRef.current = true
    }, [props.residents, props.exchanges, props.selectedKey, props.matches, props.reducedMotion])

    const cursor = useHotelCanvasCursor({
      hits: hitBoxesRef,
      size: sizeRef,
      camera: cameraRef,
      selectedKey: () => propsRef.current.selectedKey,
      onCursor: (key) => propsRef.current.onCursor(key),
      changed: (moved) => {
        dirtyRef.current = true
        if (moved) {
          userMovedRef.current = true
        }
      }
    })

    // Labels use the pixel font; redraw once it has loaded.
    useEffect(() => {
      let cancelled = false
      void document.fonts?.load(`13px ${HOTEL_FONT}`).then(() => {
        if (!cancelled) {
          dirtyRef.current = true
        }
      })
      return () => {
        cancelled = true
      }
    }, [])

    // The frame loop runs only while visible; returning shows the present, never a backlog.
    useEffect(() => {
      if (!props.running) {
        return
      }
      motionRef.current.reset(performance.now() + performance.timeOrigin)
      dirtyRef.current = true
      let animating = true
      const tick = (): void => {
        frameRef.current = null
        const canvas = canvasRef.current
        const ctx = canvas?.getContext('2d')
        const current = propsRef.current
        if (canvas && ctx && sizeRef.current.width > 0 && (dirtyRef.current || animating)) {
          dirtyRef.current = false
          const result = drawHotelFrame(ctx, {
            layout: current.layout,
            residents: current.residents,
            exchanges: current.exchanges,
            camera: cameraRef.current,
            width: sizeRef.current.width,
            height: sizeRef.current.height,
            dpr: sizeRef.current.dpr,
            now: performance.now() + performance.timeOrigin,
            reducedMotion: current.reducedMotion,
            selectedKey: current.selectedKey,
            hoveredKey: hoveredRef.current,
            cursorKey: cursor.drawnKey(),
            matches: current.matches,
            motion: motionRef.current
          })
          hitBoxesRef.current = result.hitBoxes
          bubblesRef.current?.place(result.hitBoxes, sizeRef.current)
          // How many residents are drawn inside the view: observable proof that Fit fits everyone.
          const inView = String(hotelResidentsInView(result.hitBoxes, sizeRef.current))
          if (wrapRef.current && wrapRef.current.dataset.hotelInView !== inView) {
            wrapRef.current.dataset.hotelInView = inView
          }
          animating = result.animating
        }
        frameRef.current = requestAnimationFrame(tick)
      }
      frameRef.current = requestAnimationFrame(tick)
      return () => {
        if (frameRef.current !== null) {
          cancelAnimationFrame(frameRef.current)
          frameRef.current = null
        }
      }
    }, [props.running, cursor])

    // Wheel zoom needs a non-passive listener to keep the page from scrolling.
    useEffect(() => {
      const canvas = canvasRef.current
      if (!canvas) {
        return
      }
      const onWheel = (event: WheelEvent): void => {
        event.preventDefault()
        const rect = canvas.getBoundingClientRect()
        if (event.ctrlKey || Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
          zoomAround(
            Math.exp(-event.deltaY * 0.0016),
            event.clientX - rect.left,
            event.clientY - rect.top
          )
        } else {
          cameraRef.current = { ...cameraRef.current, ox: cameraRef.current.ox - event.deltaX }
          userMovedRef.current = true
          dirtyRef.current = true
        }
      }
      canvas.addEventListener('wheel', onWheel, { passive: false })
      return () => canvas.removeEventListener('wheel', onWheel)
    }, [])

    const dragRef = useRef<{ x: number; y: number; ox: number; oy: number; moved: boolean } | null>(
      null
    )

    const hitAt = (clientX: number, clientY: number): HotelHitBox | null => {
      const rect = canvasRef.current?.getBoundingClientRect()
      if (!rect) {
        return null
      }
      const x = clientX - rect.left
      const y = clientY - rect.top
      let best: HotelHitBox | null = null
      for (const box of hitBoxesRef.current) {
        if (x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h) {
          // A mail bubble is drawn on top and wins; among residents the front-most (lowest) wins.
          if (box.kind === 'exchange') {
            return box
          }
          if (!best || box.y + box.h > best.y + best.h) {
            best = box
          }
        }
      }
      return best
    }

    return (
      <div ref={wrapRef} data-hotel-office-canvas-wrap="">
        <canvas
          ref={canvasRef}
          data-hotel-office-canvas=""
          role="application"
          aria-label={props.label}
          aria-describedby={props.captionId}
          tabIndex={0}
          onFocus={(event) => {
            // Only a keyboard arrival shows the cursor; a click focuses the canvas too.
            if (!event.currentTarget.matches(':focus-visible')) {
              return
            }
            cursor.start()
          }}
          onBlur={cursor.stop}
          onPointerDown={(event) => {
            if (event.button !== 0) {
              return
            }
            event.currentTarget.setPointerCapture(event.pointerId)
            dragRef.current = {
              x: event.clientX,
              y: event.clientY,
              ox: cameraRef.current.ox,
              oy: cameraRef.current.oy,
              moved: false
            }
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current
            if (drag) {
              const dx = event.clientX - drag.x
              const dy = event.clientY - drag.y
              if (drag.moved || Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) {
                drag.moved = true
                cameraRef.current = { ...cameraRef.current, ox: drag.ox + dx, oy: drag.oy + dy }
                userMovedRef.current = true
                dirtyRef.current = true
              }
              return
            }
            const hovered = hitAt(event.clientX, event.clientY)?.key ?? null
            if (hovered !== hoveredRef.current) {
              hoveredRef.current = hovered
              event.currentTarget.style.cursor = hovered ? 'pointer' : 'grab'
              dirtyRef.current = true
            }
          }}
          onPointerUp={(event) => {
            const drag = dragRef.current
            dragRef.current = null
            if (drag && !drag.moved) {
              const hit = hitAt(event.clientX, event.clientY)
              if (hit?.kind === 'exchange') {
                props.onSelectExchange(hit.key)
              } else {
                props.onSelect(hit?.key ?? null)
                if (hit) {
                  cursor.place(hit.key)
                }
              }
            }
          }}
          onPointerCancel={() => {
            dragRef.current = null
          }}
          onPointerLeave={() => {
            if (hoveredRef.current) {
              hoveredRef.current = null
              dirtyRef.current = true
            }
          }}
          onKeyDown={(event) => {
            const { width, height } = sizeRef.current
            const pan = (dx: number, dy: number): void => {
              cameraRef.current = {
                ...cameraRef.current,
                ox: cameraRef.current.ox + dx,
                oy: cameraRef.current.oy + dy
              }
              userMovedRef.current = true
              dirtyRef.current = true
            }
            // Arrows move the cursor between residents; with Shift they pan the view.
            const move = (dx: number, dy: number): void =>
              event.shiftKey ? pan(dx * -48, dy * -48) : cursor.move(dx, dy)
            switch (event.key) {
              case '+':
              case '=':
                zoomAround(1.25, width / 2, height / 2)
                break
              case '-':
                zoomAround(0.8, width / 2, height / 2)
                break
              case '0':
                userMovedRef.current = false
                fit()
                break
              case 'ArrowLeft':
                move(-1, 0)
                break
              case 'ArrowRight':
                move(1, 0)
                break
              case 'ArrowUp':
                move(0, -1)
                break
              case 'ArrowDown':
                move(0, 1)
                break
              case 'Enter':
              case ' ':
                if (!cursor.current()) {
                  return
                }
                props.onSelect(cursor.current())
                break
              case 'Escape':
                props.onSelect(null)
                break
              default:
                return
            }
            event.preventDefault()
          }}
        />
        <HotelBubbleButtons
          ref={bubblesRef}
          exchanges={props.exchanges}
          labelFor={props.exchangeLabel}
          onSelect={props.onSelectExchange}
        />
      </div>
    )
  }
)
