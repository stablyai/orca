// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { startOpeningWhatWasPressed } from './pressed-target.web'
import { startIgnoringRepeatTaps } from './repeat-tap.web'
import { watchSight } from './sight.web'

vi.mock('react-native-web/dist/modules/usePressEvents/PressResponder', () => ({ pressRules: {} }))

const answered: string[] = []

afterEach(() => {
  answered.length = 0
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function showApproval(command: string): HTMLButtonElement {
  const allow = document.createElement('button')
  allow.addEventListener('click', () => answered.push(command))
  document.body.replaceChildren(allow)
  return allow
}

function finger(type: 'touchstart' | 'touchend' | 'click', target: Element): void {
  const event =
    type === 'click'
      ? new MouseEvent(type, { bubbles: true, detail: 1 })
      : new Event(type, { bubbles: true })
  Object.defineProperty(event, 'isTrusted', { value: true })
  Object.defineProperty(event, 'touches', {
    value: type === 'touchstart' ? [{ clientX: 5, clientY: 5 }] : []
  })
  target.dispatchEvent(event)
}

// The browser clicks what is under the lifting finger, which can be the next command's Allow.
it('allows nothing when the pressed approval was replaced before the finger lifted', () => {
  // Long after the last touch, as a single tap is.
  vi.spyOn(performance, 'now').mockReturnValue(60_000)
  startOpeningWhatWasPressed()
  const first = showApproval('pnpm test')
  finger('touchstart', first)
  const next = showApproval('git branch -D old')
  finger('touchend', first)
  finger('click', next)
  expect(answered).toEqual([])

  finger('touchstart', next)
  finger('touchend', next)
  finger('click', next)
  expect(answered).toEqual(['git branch -D old'])
})

function watchTaps(now: number): (target: Element) => void {
  vi.useFakeTimers({ now, toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => run())
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly report: (entries: unknown[]) => void) {}
      observe = (target: Element) => this.report([{ target, isIntersecting: true }])
    }
  )
  startIgnoringRepeatTaps()
  return (target) => {
    const down = new Event('pointerdown', { bubbles: true })
    Object.defineProperties(down, {
      isPrimary: { value: true },
      timeStamp: { value: performance.now() }
    })
    target.dispatchEvent(down)
    finger('click', target)
  }
}

// A command that comes in behind a sheet has been up for long by the time the sheet goes.
it('allows nothing the finger met before it had been in sight for a moment', () => {
  const tap = watchTaps(100_000)
  const allow = showApproval('git push --force')
  const sheet = document.createElement('div')
  document.body.append(sheet)
  let onTop: Element = sheet
  document.elementFromPoint = () => onTop
  watchSight(allow)

  vi.advanceTimersByTime(1_000)
  onTop = allow
  document.dispatchEvent(new Event('visibilitychange'))
  vi.advanceTimersByTime(380)
  tap(allow)
  expect(answered).toEqual([])

  vi.advanceTimersByTime(20)
  tap(allow)
  expect(answered).toEqual(['git push --force'])
})

// Rows close up when one is answered on the computer, and the next command's Allow slides under the finger.
it('allows nothing that has only just come to lie under the finger', async () => {
  const tap = watchTaps(200_000)
  const allow = showApproval('rm -rf build')
  let top = 300
  allow.getBoundingClientRect = () => new DOMRect(0, top, 100, 44)
  document.elementFromPoint = () => allow
  const rowAbove = document.createElement('div')
  const list = document.createElement('div')
  list.append(rowAbove, allow)
  document.body.append(list)
  watchSight(allow)

  await vi.advanceTimersByTimeAsync(1_000)
  rowAbove.remove()
  top = 200
  await vi.advanceTimersByTimeAsync(380)
  tap(allow)
  expect(answered).toEqual([])

  await vi.advanceTimersByTimeAsync(100)
  tap(allow)
  expect(answered).toEqual(['rm -rf build'])
})
