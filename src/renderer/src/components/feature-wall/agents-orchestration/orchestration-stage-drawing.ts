import { arrowPathFromCoordTo } from './orchestration-bubble-path'

/** Draws an arrow from the coordinator's card to each child card on the stage. */
export function drawDelegationArrows(arrows: SVGSVGElement, stage: HTMLElement): void {
  arrows.removeAttribute('data-fading')
  const stageRect = stage.getBoundingClientRect()
  arrows.setAttribute('viewBox', `0 0 ${stageRect.width} ${stageRect.height}`)
  arrows.setAttribute('width', String(stageRect.width))
  arrows.setAttribute('height', String(stageRect.height))
  const coordEl = stage.querySelector('[data-feature-wall-card="coord"]')
  if (!(coordEl instanceof HTMLElement)) {
    arrows.innerHTML = ''
    return
  }
  const codexEl = stage.querySelector('[data-feature-wall-card="child"]')
  const claudeEl = stage.querySelector('[data-feature-wall-card="child-claude"]')
  const paths: string[] = []
  if (codexEl instanceof HTMLElement) {
    paths.push(arrowPathFromCoordTo(coordEl, codexEl, stageRect))
  }
  if (claudeEl instanceof HTMLElement) {
    paths.push(arrowPathFromCoordTo(coordEl, claudeEl, stageRect))
  }
  arrows.innerHTML = paths.map((d) => `<path d="${d}"/>`).join('')
}

/** The envelope that flies along `path` when one agent messages another. */
export function createMessageBubble(path: string): HTMLDivElement {
  const bubble = document.createElement('div')
  bubble.className = 'feature-wall-bubble'
  bubble.style.offsetPath = `path("${path}")`
  bubble.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden>' +
    '<rect x="3" y="5" width="18" height="14" rx="2"/>' +
    '<path d="M3 7l9 6 9-6"/></svg>'
  return bubble
}
