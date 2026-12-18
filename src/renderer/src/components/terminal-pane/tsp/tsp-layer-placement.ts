// Places layer sheets against the surface: above the dock (composer), or beside another node or an editor's caret.
import { useLayoutEffect, useState } from 'react'

export type TspLayerTarget =
  | { type: 'dock' }
  | { type: 'node'; id: string; side: 'above' | 'below' }
  | { type: 'caret'; editorId: string }

/** Where a sheet sits, in px inside the layer host: `left` plus `top` or `bottom`. */
export type TspLayerPlacement = { left: number; top?: number; bottom?: number; width?: number }

// Px a placed sheet keeps from the layer's sides.
const EDGE = 8
const COMPOSER_CARD = '[data-tsp-role="omp.editor"]'

function measure(element: HTMLElement, target: TspLayerTarget): TspLayerPlacement | null {
  const surface = element.closest('[data-tsp-surface]')
  const layer = element.closest('[data-tsp-layer]') ?? element.offsetParent
  if (!surface || !layer) {
    return null
  }
  const box = layer.getBoundingClientRect()
  if (target.type === 'dock') {
    const composer = composerRect(surface)
    return composer
      ? { left: composer.left - box.left, bottom: box.bottom - composer.top, width: composer.width }
      : null
  }
  // Keeps a sheet of the current width inside the layer.
  const clampLeft = (left: number): number =>
    Math.max(EDGE, Math.min(left, box.width - element.getBoundingClientRect().width - EDGE))
  if (target.type === 'caret') {
    const editor = surface.querySelector(`[data-tsp-id="${CSS.escape(target.editorId)}"]`)
    const caret = editor?.querySelector('[data-tsp-caret]') ?? editor
    if (!editor || !caret) {
      return null
    }
    // Rises from the composer card's top edge (else the editor's), aligned with the caret, never past the card's sides.
    const card = (editor.closest(COMPOSER_CARD) ?? editor).getBoundingClientRect()
    const width = Math.min(element.getBoundingClientRect().width, card.width)
    const left = Math.max(
      card.left,
      Math.min(caret.getBoundingClientRect().left, card.right - width)
    )
    return { left: left - box.left, bottom: box.bottom - card.top, width: card.width }
  }
  const node = surface.querySelector(`[data-tsp-id="${CSS.escape(target.id)}"]`)
  if (!node) {
    return null
  }
  const rect = node.getBoundingClientRect()
  const left = clampLeft(rect.left - box.left)
  return target.side === 'above'
    ? { left, bottom: box.bottom - rect.top }
    : { left, top: rect.bottom - box.top }
}

/** The composer card (omp's `omp.editor` column), else the dock's content column. */
function composerRect(surface: Element): DOMRect | null {
  const card = surface.querySelector(`[data-tsp-dock] ${COMPOSER_CARD}`)
  if (card) {
    return card.getBoundingClientRect()
  }
  const dock = surface.querySelector('[data-tsp-dock]')
  if (!dock) {
    return null
  }
  const column = (dock.firstElementChild ?? dock).getBoundingClientRect()
  return new DOMRect(column.left, dock.getBoundingClientRect().top, column.width, column.height)
}

function samePlacement(a: TspLayerPlacement | null, b: TspLayerPlacement | null): boolean {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.left === b.left &&
      a.top === b.top &&
      a.bottom === b.bottom &&
      a.width === b.width)
  )
}

function toLayerTarget(
  type: TspLayerTarget['type'] | undefined,
  id: string | undefined,
  side: 'above' | 'below' | undefined
): TspLayerTarget | undefined {
  if (type === 'dock') {
    return { type: 'dock' }
  }
  if (type === 'node' && id !== undefined && side !== undefined) {
    return { type: 'node', id, side }
  }
  if (type === 'caret' && id !== undefined) {
    return { type: 'caret', editorId: id }
  }
  return undefined
}

/** Measures `target` relative to the layer holding `ref`; null when it is not drawn (then place by size). */
export function useTspLayerPlacement(
  ref: React.RefObject<HTMLElement | null>,
  target: TspLayerTarget | undefined
): TspLayerPlacement | null {
  const [placement, setPlacement] = useState<TspLayerPlacement | null>(null)
  // Primitive deps keep the observers across renders that rebuild an equal target object.
  const type = target?.type
  const id =
    target?.type === 'node' ? target.id : target?.type === 'caret' ? target.editorId : undefined
  const side = target?.type === 'node' ? target.side : undefined
  useLayoutEffect(() => {
    const element = ref.current
    const current = toLayerTarget(type, id, side)
    if (!element || !current) {
      setPlacement(null)
      return
    }
    const update = (): void => {
      const next = measure(element, current)
      setPlacement((previous) => (samePlacement(previous, next) ? previous : next))
    }
    update()
    const surface = element.closest('[data-tsp-surface]')
    if (!surface || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(update)
    observer.observe(surface)
    observer.observe(element)
    const dock = surface.querySelector('[data-tsp-dock]')
    if (dock) {
      observer.observe(dock)
    }
    // Anchors also move without resizing: a scrolled region, a caret-only update, content shifting above.
    let frame = 0
    const schedule = (): void => {
      if (frame === 0) {
        frame = requestAnimationFrame(() => {
          frame = 0
          update()
        })
      }
    }
    surface.addEventListener('scroll', schedule, { capture: true, passive: true })
    const mutations = new MutationObserver(schedule)
    mutations.observe(surface, { subtree: true, childList: true, characterData: true })
    return () => {
      observer.disconnect()
      mutations.disconnect()
      surface.removeEventListener('scroll', schedule, { capture: true })
      cancelAnimationFrame(frame)
    }
  }, [ref, type, id, side])
  return placement
}
