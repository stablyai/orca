// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { WorkerDockGlyph } from '@/components/native-chat/tools/tasks/dock/WorkerDockGlyph'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { installBodyOverlayAttributes } from './body-overlay-attributes'

type CssBlock = { prelude: string; body: string; parents: string[] }

function parseCssBlocks(css: string): CssBlock[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const blocks: CssBlock[] = []
  const open: { prelude: string; start: number }[] = []
  let preludeStart = 0
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (char === '{') {
      open.push({ prelude: source.slice(preludeStart, index).trim(), start: index + 1 })
      preludeStart = index + 1
    } else if (char === '}') {
      const block = open.pop()
      if (block) {
        blocks.push({
          prelude: block.prelude,
          body: source.slice(block.start, index),
          parents: open.map((parent) => parent.prelude)
        })
      }
      preludeStart = index + 1
    } else if (char === ';') {
      preludeStart = index + 1
    }
  }
  return blocks
}

function splitTopLevelSelectors(selectorList: string): string[] {
  const result: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < selectorList.length; index++) {
    const char = selectorList[index]
    if (char === '(' || char === '[') {
      depth++
    } else if (char === ')' || char === ']') {
      depth = Math.max(0, depth - 1)
    } else if (char === ',' && depth === 0) {
      result.push(selectorList.slice(start, index).trim())
      start = index + 1
    }
  }
  result.push(selectorList.slice(start).trim())
  return result.filter(Boolean)
}

function normalizeSelector(selector: string): string {
  return selector
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s*,\s*/g, ', ')
    .trim()
}

function expandBlockSelectors(block: CssBlock): string[] {
  const own = splitTopLevelSelectors(block.prelude)
  if (block.parents.length === 0) {
    return own.map(normalizeSelector)
  }
  const parents = block.parents.reduce<string[]>((acc, prelude) => {
    const next = splitTopLevelSelectors(prelude)
    return acc.length === 0 ? next : acc.flatMap((a) => next.map((b) => `${a} ${b}`))
  }, [])
  return parents.flatMap((parent) =>
    own.map((selector) =>
      normalizeSelector(
        selector.includes('&') ? selector.replaceAll('&', parent) : `${parent} ${selector}`
      )
    )
  )
}

function parseDeclarations(body: string): Record<string, string> {
  return Object.fromEntries(
    body
      .split(';')
      .map((part) => part.split(':').map((side) => side.trim()))
      .filter((pair): pair is [string, string] => pair.length === 2 && pair[0] !== '')
  )
}

const mainCss = readFileSync(join(import.meta.dirname, '../../assets/main.css'), 'utf8')
const allBlocks = parseCssBlocks(mainCss)

const modalBlurAnimationBlocks = allBlocks.filter((block) => {
  const full = `${block.parents.join(' ')} ${block.prelude}`
  const decls = parseDeclarations(block.body)
  return (
    full.includes('data-modal-overlay-open') &&
    (decls.animation === 'none' || decls['animation-play-state'] === 'paused')
  )
})

const modalDropSelectors = modalBlurAnimationBlocks
  .filter((block) => parseDeclarations(block.body).animation === 'none')
  .flatMap(expandBlockSelectors)

const modalPauseSelectors = modalBlurAnimationBlocks
  .filter((block) => parseDeclarations(block.body)['animation-play-state'] === 'paused')
  .flatMap(expandBlockSelectors)

const stackedModalBlurRule = allBlocks.find(
  (block) =>
    block.parents.length === 0 &&
    parseDeclarations(block.body).filter === 'blur(2px)' &&
    block.prelude.includes(':has(')
)

const elementOnly = (selectors: string[]): string[] =>
  selectors.filter((selector) => !/::?(?:before|after)\b/.test(selector))

const pseudoElement = (selectors: string[], pseudo: '::before' | '::after'): string[] =>
  selectors
    .filter((selector) => selector.endsWith(pseudo))
    .map((selector) => selector.slice(0, -pseudo.length))

// happy-dom's SelectorParser rejects leading combinators inside :has(~ ...); evaluate that
// sibling check directly against the DOM while letting happy-dom evaluate every other selector.
function matchesSelector(element: Element, selector: string): boolean {
  const hasStart = selector.indexOf(':has(~ ')
  if (hasStart === -1) {
    return element.matches(selector)
  }
  let depth = 0
  let hasEnd = -1
  for (let index = hasStart + 4; index < selector.length; index++) {
    if (selector[index] === '(') {
      depth++
    } else if (selector[index] === ')') {
      depth--
      if (depth === 0) {
        hasEnd = index
        break
      }
    }
  }
  if (hasEnd === -1) {
    throw new Error(`Unclosed :has() in selector: ${selector}`)
  }
  const hostSelector = selector.slice(0, hasStart).trim()
  const siblingSelector = selector.slice(hasStart + ':has(~ '.length, hasEnd).trim()
  const descendantSelector = selector.slice(hasEnd + 1).trim()
  if (!element.matches(descendantSelector)) {
    return false
  }
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (!ancestor.matches(hostSelector)) {
      continue
    }
    for (let sibling = ancestor.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
      if (sibling.matches(siblingSelector)) {
        return true
      }
    }
  }
  return false
}

const matchesAny = (element: Element, selectors: string[]): boolean =>
  selectors.some((selector) => matchesSelector(element, selector))

const flushMutations = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('modal-blur covered animation suspension (#67238)', () => {
  let disposeOverlayObserver: (() => void) | null = null

  afterEach(() => {
    disposeOverlayObserver?.()
    disposeOverlayObserver = null
    cleanup()
    document.documentElement.removeAttribute('data-reduce-effects')
    document.body.removeAttribute('data-modal-overlay-open')
    document.body.removeAttribute('data-onboarding-overlay-open')
    document.body.innerHTML = ''
  })

  it('suspends covered working indicators behind a blurred modal while keeping foreground and finite motion running', async () => {
    expect(modalDropSelectors.length).toBeGreaterThan(0)
    expect(modalPauseSelectors.length).toBeGreaterThan(0)

    const dropSelectors = elementOnly(modalDropSelectors)
    const pauseSelectors = elementOnly(modalPauseSelectors)
    const pauseBeforeSelectors = pseudoElement(modalPauseSelectors, '::before')
    const pauseAfterSelectors = pseudoElement(modalPauseSelectors, '::after')

    disposeOverlayObserver = installBodyOverlayAttributes()

    const { container } = render(
      <div className="app-layout">
        <div data-testid="workspace">
          <AgentWorkingSpinner size={12} />
          <span data-testid="bg-pulse" className="agent-working-pulse" />
          <LoadingSpinner />
          <span data-testid="bg-stale-shimmer" className="stale-review-shimmer shimmer" />
          <WorkerDockGlyph glyph="running" chip />
          <span data-testid="bg-spin" className="animate-spin" />
          <span data-testid="bg-motion-spin" className="motion-safe:animate-spin" />
          <span data-testid="bg-tw-pulse" className="animate-pulse" />
          <span data-testid="bg-motion-pulse" className="motion-safe:animate-pulse" />
          <span data-testid="bg-shimmer" className="shimmer" />
          <span data-testid="bg-shimmer-once" className="shimmer shimmer-once" />
          <span data-testid="bg-finite-leave" className="native-chat-quiet-turn-leave" />
          <div data-testid="bg-palette-skel" className="palette-skeleton-bar" />
          <div data-testid="bg-composer-skel" data-composer-field-skeleton-bar="" />
          <div
            data-testid="bg-browser-glow"
            className="browser-agent-cursor-layer"
            data-agent-active=""
          />
          <div
            data-testid="bg-board-trigger"
            data-workspace-board-trigger=""
            data-workspace-board-preview="true"
          />
          <div data-testid="bg-tour-ring" className="orca-contextual-tour-target-rings" />
        </div>
        <div className="window-controls" />
      </div>
    )

    const bgRing = container.querySelector('[data-agent-spinner]')!
    const bgPulse = container.querySelector('[data-testid="bg-pulse"]')!
    const bgLoading = container.querySelector('.loading-spinner')!
    const bgStaleShimmer = container.querySelector('[data-testid="bg-stale-shimmer"]')!
    const bgDotCells = [...container.querySelectorAll('.worker-dock-dot-cell')]
    const bgSpin = container.querySelector('[data-testid="bg-spin"]')!
    const bgMotionSpin = container.querySelector('[data-testid="bg-motion-spin"]')!
    const bgTwPulse = container.querySelector('[data-testid="bg-tw-pulse"]')!
    const bgMotionPulse = container.querySelector('[data-testid="bg-motion-pulse"]')!
    const bgShimmer = container.querySelector('[data-testid="bg-shimmer"]')!
    const bgShimmerOnce = container.querySelector('[data-testid="bg-shimmer-once"]')!
    const bgFiniteLeave = container.querySelector('[data-testid="bg-finite-leave"]')!
    const bgPaletteSkel = container.querySelector('[data-testid="bg-palette-skel"]')!
    const bgComposerSkel = container.querySelector('[data-testid="bg-composer-skel"]')!
    const bgBrowserGlow = container.querySelector('[data-testid="bg-browser-glow"]')!
    const bgBoardTrigger = container.querySelector('[data-testid="bg-board-trigger"]')!
    const bgTourRing = container.querySelector('[data-testid="bg-tour-ring"]')!

    expect(bgDotCells).toHaveLength(9)

    // Before any modal opens, nothing is suspended.
    expect(matchesAny(bgRing, dropSelectors)).toBe(false)
    expect(matchesAny(bgDotCells[0]!, dropSelectors)).toBe(false)
    expect(matchesAny(bgSpin, pauseSelectors)).toBe(false)

    // Open a modal dialog + foreground popover menu on document.body (outside .app-layout).
    const overlay1 = document.createElement('div')
    overlay1.dataset.slot = 'dialog-overlay'
    overlay1.dataset.state = 'open'
    const dialog1 = document.createElement('div')
    dialog1.dataset.slot = 'dialog-content'
    dialog1.innerHTML =
      '<span class="agent-working-spinner" data-role="fg-ring"></span><span class="animate-spin" data-role="fg-spin"></span>'
    const popoverMenu = document.createElement('div')
    popoverMenu.innerHTML = '<span class="animate-spin" data-role="menu-spin"></span>'
    document.body.append(overlay1, dialog1, popoverMenu)
    await flushMutations()

    expect(document.body.hasAttribute('data-modal-overlay-open')).toBe(true)

    // Covered shared-clock indicators drop their animation (so close re-anchors phase via animationstart).
    for (const el of [bgRing, bgPulse, bgLoading, bgStaleShimmer, ...bgDotCells]) {
      expect(matchesAny(el, dropSelectors)).toBe(true)
    }

    // Covered generic endless loops pause in place.
    for (const el of [bgSpin, bgMotionSpin, bgTwPulse, bgMotionPulse, bgShimmer, bgBoardTrigger]) {
      expect(matchesAny(el, pauseSelectors)).toBe(true)
    }
    expect(matchesAny(bgPaletteSkel, pauseAfterSelectors)).toBe(true)
    expect(matchesAny(bgComposerSkel, pauseAfterSelectors)).toBe(true)
    expect(matchesAny(bgBrowserGlow, pauseBeforeSelectors)).toBe(true)
    expect(matchesAny(bgTourRing, pauseBeforeSelectors)).toBe(true)

    // Finite animations behind the modal keep running so they still finish.
    for (const el of [bgShimmerOnce, bgFiniteLeave]) {
      expect(matchesAny(el, dropSelectors)).toBe(false)
      expect(matchesAny(el, pauseSelectors)).toBe(false)
    }

    // Foreground dialog and portaled menu keep their motion running.
    const fgRing = dialog1.querySelector('[data-role="fg-ring"]')!
    const fgSpin = dialog1.querySelector('[data-role="fg-spin"]')!
    const menuSpin = popoverMenu.querySelector('[data-role="menu-spin"]')!
    expect(matchesAny(fgRing, dropSelectors)).toBe(false)
    expect(matchesAny(fgSpin, pauseSelectors)).toBe(false)
    expect(matchesAny(menuSpin, pauseSelectors)).toBe(false)

    // Reduce visual effects turns off modal blur and leaves covered indicators running.
    document.documentElement.setAttribute('data-reduce-effects', '')
    expect(matchesAny(bgRing, dropSelectors)).toBe(false)
    expect(matchesAny(bgDotCells[0]!, dropSelectors)).toBe(false)
    expect(matchesAny(bgSpin, pauseSelectors)).toBe(false)
    document.documentElement.removeAttribute('data-reduce-effects')

    // Closing the overlay immediately clears the suspension (even during Radix's fade-out).
    overlay1.dataset.state = 'closed'
    await flushMutations()
    expect(document.body.hasAttribute('data-modal-overlay-open')).toBe(false)
    expect(matchesAny(bgRing, dropSelectors)).toBe(false)
    expect(matchesAny(bgDotCells[0]!, dropSelectors)).toBe(false)
    expect(matchesAny(bgSpin, pauseSelectors)).toBe(false)
  })

  it('suspends covered stacked modal indicators while keeping the topmost modal live', () => {
    expect(stackedModalBlurRule).toBeDefined()
    const stackedBlurSelector = normalizeSelector(stackedModalBlurRule!.prelude)
    expect(modalDropSelectors.some((selector) => selector.startsWith(stackedBlurSelector))).toBe(
      true
    )
    expect(modalPauseSelectors.some((selector) => selector.startsWith(stackedBlurSelector))).toBe(
      true
    )

    const dropSelectors = elementOnly(modalDropSelectors)
    const pauseSelectors = elementOnly(modalPauseSelectors)

    document.body.setAttribute('data-modal-overlay-open', '')
    const overlay1 = document.createElement('div')
    overlay1.dataset.slot = 'dialog-overlay'
    overlay1.dataset.state = 'open'
    const dialog1 = document.createElement('div')
    dialog1.dataset.slot = 'dialog-content'
    dialog1.innerHTML =
      '<span class="agent-working-spinner" data-role="d1-ring"></span><span class="animate-spin" data-role="d1-spin"></span>'
    const overlay2 = document.createElement('div')
    overlay2.dataset.slot = 'dialog-overlay'
    overlay2.dataset.state = 'open'
    const dialog2 = document.createElement('div')
    dialog2.dataset.slot = 'dialog-content'
    dialog2.innerHTML =
      '<span class="agent-working-spinner" data-role="d2-ring"></span><span class="animate-spin" data-role="d2-spin"></span>'
    document.body.append(overlay1, dialog1, overlay2, dialog2)

    const d1Ring = dialog1.querySelector('[data-role="d1-ring"]')!
    const d1Spin = dialog1.querySelector('[data-role="d1-spin"]')!
    const d2Ring = dialog2.querySelector('[data-role="d2-ring"]')!
    const d2Spin = dialog2.querySelector('[data-role="d2-spin"]')!

    expect(matchesAny(d1Ring, dropSelectors)).toBe(true)
    expect(matchesAny(d1Spin, pauseSelectors)).toBe(true)
    expect(matchesAny(d2Ring, dropSelectors)).toBe(false)
    expect(matchesAny(d2Spin, pauseSelectors)).toBe(false)

    // When the upper modal enters its closing state, the lower modal immediately resumes.
    overlay2.dataset.state = 'closed'
    expect(matchesAny(d1Ring, dropSelectors)).toBe(false)
    expect(matchesAny(d1Spin, pauseSelectors)).toBe(false)
  })

  it('suspends covered onboarding animations when a dialog stacks over onboarding while keeping foreground onboarding live', async () => {
    const dropSelectors = elementOnly(modalDropSelectors)
    const pauseSelectors = elementOnly(modalPauseSelectors)

    disposeOverlayObserver = installBodyOverlayAttributes()

    const { container } = render(
      <div className="app-layout">
        <div data-testid="workspace">
          <AgentWorkingSpinner size={12} />
        </div>
      </div>
    )
    const bgRing = container.querySelector('[data-agent-spinner]')!

    const onboarding = document.createElement('div')
    onboarding.dataset.onboardingOverlay = ''
    onboarding.innerHTML =
      '<div class="onboarding-launch-demo"><span data-demo="cursor"></span></div>'
    document.body.append(onboarding)
    await flushMutations()

    expect(document.body.hasAttribute('data-onboarding-overlay-open')).toBe(true)
    const demoCursor = onboarding.querySelector('[data-demo="cursor"]')!
    expect(matchesAny(bgRing, dropSelectors)).toBe(true)
    expect(matchesAny(demoCursor, pauseSelectors)).toBe(false)

    // Stacking a confirmation dialog over onboarding blurs and pauses onboarding's demo loop too.
    const overlay = document.createElement('div')
    overlay.dataset.slot = 'dialog-overlay'
    overlay.dataset.state = 'open'
    document.body.append(overlay)
    await flushMutations()

    expect(matchesAny(demoCursor, pauseSelectors)).toBe(true)
  })

  it('keeps rightmost selectors targeted (no universal * wildcard) so modal toggles avoid whole-subtree restyles', () => {
    for (const selector of [...modalDropSelectors, ...modalPauseSelectors]) {
      expect(selector).not.toMatch(/(?:^|[\s>,(])\*(?:$|[\s),])/)
    }
  })
})
