import { NOTE_TARGETS } from './review-migration-scenario'
import { translate } from '@/i18n/i18n'

export type TerminalPhaseContext = {
  term: HTMLDivElement
  diffScroll: HTMLDivElement
  wait: (ms: number) => Promise<void>
  isCancelled: () => boolean
  getNewLineNo: (target: { hunk: number; lineIdx: number }) => string
}

export function resetTerminal(term: HTMLDivElement): void {
  clearLine(term, '[data-term-line-start]')
  clearLine(term, '[data-term-line-loaded]')
  clearLine(term, '[data-term-line-ack-0]')
  clearLine(term, '[data-term-line-ack-1]')
  clearLine(term, '[data-term-line-tail]')
}

function clearLine(term: HTMLDivElement, selector: string): void {
  const el = term.querySelector<HTMLDivElement>(selector)
  if (el) {
    el.replaceChildren()
  }
}

function createSpan(className: string, text?: string): HTMLSpanElement {
  const span = document.createElement('span')
  span.className = className
  if (text !== undefined) {
    span.textContent = text
  }
  return span
}

async function typeInto(
  ctx: TerminalPhaseContext,
  selector: string,
  text: string,
  perChar = 14
): Promise<void> {
  const el = ctx.term.querySelector<HTMLElement>(selector)
  if (!el) {
    return
  }
  for (const ch of text) {
    if (ctx.isCancelled()) {
      return
    }
    el.textContent = (el.textContent ?? '') + ch
    await ctx.wait(perChar)
  }
}

export async function runTerminalPhase(ctx: TerminalPhaseContext): Promise<void> {
  const { term, diffScroll, wait, isCancelled } = ctx
  diffScroll.classList.add('is-hidden')
  term.classList.add('is-visible')
  await wait(280)
  if (isCancelled()) {
    return
  }
  const startEl = term.querySelector<HTMLDivElement>('[data-term-line-start]')
  if (startEl) {
    const startedText = translate(
      'auto.components.feature.wall.WorkbenchAnimatedVisual.431ca9842a',
      'Claude Code session started'
    )
    startEl.replaceChildren(createSpan('ravs-term-muted', `● ${startedText}`))
  }
  await wait(520)
  if (isCancelled()) {
    return
  }
  const loadedEl = term.querySelector<HTMLDivElement>('[data-term-line-loaded]')
  if (loadedEl) {
    const loadedText = translate(
      'auto.components.feature.wall.reviewStoryboard.loadedNotes',
      'Loaded {{count}} review notes from Quibo',
      { count: NOTE_TARGETS.length }
    )
    loadedEl.replaceChildren(
      createSpan('ravs-term-check', '✓'),
      createSpan('ravs-term-muted', loadedText)
    )
  }
  await wait(520)
  if (isCancelled()) {
    return
  }
  for (let i = 0; i < NOTE_TARGETS.length && i < 2; i++) {
    const target = NOTE_TARGETS[i]
    const lineNo = ctx.getNewLineNo(target)
    const ackSelector = i === 0 ? '[data-term-line-ack-0]' : '[data-term-line-ack-1]'
    const ackEl = term.querySelector<HTMLDivElement>(ackSelector)
    if (ackEl) {
      const lineLabel = translate(
        'auto.components.feature.wall.reviewStoryboard.lineNumber',
        'line {{lineNo}}',
        { lineNo }
      )
      ackEl.replaceChildren(
        document.createTextNode('  '),
        createSpan('ravs-term-glyph', '•'),
        createSpan('ravs-term-muted', lineLabel),
        document.createTextNode(` ${target.summary}`)
      )
      await wait(360)
      if (isCancelled()) {
        return
      }
    }
  }
  const tail = term.querySelector<HTMLDivElement>('[data-term-line-tail]')
  if (tail) {
    const spinner = createSpan('ravs-term-spinner')
    spinner.setAttribute('aria-hidden', 'true')
    const tailText = createSpan('ravs-term-muted')
    tailText.setAttribute('data-term-tail-text', '')
    tail.replaceChildren(spinner, tailText)
  }
  await typeInto(
    ctx,
    '[data-term-tail-text]',
    translate(
      'auto.components.feature.wall.reviewStoryboard.fixingBothIssues',
      'Fixing both issues...'
    ),
    14
  )
  if (isCancelled()) {
    return
  }
  await wait(3200)
}
