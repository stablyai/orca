// The office canvas's keyboard cursor: which resident it is on, whether the canvas has keyboard
// focus (only then is the cursor drawn and named), and moving it so the view keeps it on screen.
import { useState } from 'react'
import type { HotelCamera, HotelHitBox } from './hotel-scene'
import {
  hotelCameraShowing,
  hotelResidentInDirection,
  hotelResidentNearest
} from './hotel-canvas-keys'

type Box<T> = { current: T }

export type HotelCanvasCursor = {
  /** The resident to draw the cursor on, or null while the canvas lacks keyboard focus. */
  drawnKey: () => string | null
  current: () => string | null
  /** Put the cursor on a resident (a click does this, so the keyboard carries on from there). */
  place: (key: string | null) => void
  /** Keyboard use begins: the cursor starts where it was, else on the selection, else mid-view. */
  start: () => void
  stop: () => void
  /** Move to the nearest resident in a direction; the camera follows if it must. */
  move: (dx: number, dy: number) => void
}

type CursorDeps = {
  hits: Box<HotelHitBox[]>
  /** The camera the hits were drawn with; the camera can move again before the next draw. */
  hitsCamera: Box<HotelCamera>
  size: Box<{ width: number; height: number }>
  camera: Box<HotelCamera>
  selectedKey: () => string | null
  onCursor: (key: string | null) => void
  /** Something changed that needs a redraw; `moved` when the camera moved for the cursor. */
  changed: (moved: boolean) => void
}

/** One stable cursor for the canvas's lifetime; its deps are refs and ref-reading callbacks. */
export function useHotelCanvasCursor(deps: CursorDeps): HotelCanvasCursor {
  return useState(() => createCursor(deps))[0]
}

/** Where a resident's hit box is under the current camera, from where it was last drawn. */
function boxNow(deps: CursorDeps, key: string): HotelHitBox | null {
  const hit = deps.hits.current.find((entry) => entry.key === key)
  if (!hit) {
    return null
  }
  const drawn = deps.hitsCamera.current
  const camera = deps.camera.current
  const k = camera.scale / drawn.scale
  return {
    ...hit,
    x: (hit.x - drawn.ox) * k + camera.ox,
    y: (hit.y - drawn.oy) * k + camera.oy,
    w: hit.w * k,
    h: hit.h * k
  }
}

function createCursor(deps: CursorDeps): HotelCanvasCursor {
  const cursorRef: Box<string | null> = { current: null }
  const keyboardRef: Box<boolean> = { current: false }
  // Move the camera only as far as needed to show the resident.
  const follow = (key: string | null): void => {
    const box = key ? boxNow(deps, key) : null
    if (!box) {
      return
    }
    const shown = hotelCameraShowing(deps.camera.current, box, deps.size.current)
    if (shown !== deps.camera.current) {
      deps.camera.current = shown
      deps.changed(true)
    }
  }
  const place = (key: string | null): void => {
    cursorRef.current = key
    deps.changed(false)
    if (keyboardRef.current) {
      deps.onCursor(key)
    }
  }
  const start = (): void => {
    keyboardRef.current = true
    const known = (key: string | null): key is string =>
      key !== null && deps.hits.current.some((hit) => hit.key === key)
    const { width, height } = deps.size.current
    const selected = deps.selectedKey()
    place(
      known(cursorRef.current)
        ? cursorRef.current
        : known(selected)
          ? selected
          : hotelResidentNearest(deps.hits.current, width / 2, height / 2)
    )
    // The view may have moved since the cursor was last shown: bring it back into view.
    follow(cursorRef.current)
  }
  return {
    drawnKey: () => (keyboardRef.current ? cursorRef.current : null),
    current: () => cursorRef.current,
    place,
    start,
    stop: () => {
      keyboardRef.current = false
      deps.changed(false)
      deps.onCursor(null)
    },
    move: (dx, dy) => {
      if (!keyboardRef.current || !cursorRef.current) {
        start()
        return
      }
      const next = hotelResidentInDirection(deps.hits.current, cursorRef.current, dx, dy)
      if (!next) {
        return
      }
      place(next)
      follow(next)
    }
  }
}
