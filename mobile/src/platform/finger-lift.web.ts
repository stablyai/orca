// The click a lift makes lands just after it, so what waited lets it land first.
const CLICK_MS = 50
// A lift never reaches the document when what it touched was replaced.
const STILL_DOWN_CHECK_MS = 3_000

const waiting = new Set<() => void>()
let isDown = false
let timer: ReturnType<typeof setTimeout> | undefined

function letGo(): void {
  isDown = false
  const lifted = [...waiting]
  waiting.clear()
  lifted.forEach((then) => then())
}

function touched({ touches }: TouchEvent): void {
  isDown = true
  clearTimeout(timer)
  if (touches.length === 0) {
    timer = setTimeout(letGo, CLICK_MS)
    return
  }
  const { target } = touches[0]
  const check = () => {
    if (target instanceof Node && target.isConnected) {
      timer = setTimeout(check, STILL_DOWN_CHECK_MS)
    } else {
      letGo()
    }
  }
  timer = setTimeout(check, STILL_DOWN_CHECK_MS)
}

if (typeof document !== 'undefined') {
  for (const type of ['touchstart', 'touchend', 'touchcancel'] as const) {
    document.addEventListener(type, touched, { capture: true, passive: true })
  }
}

/** Runs `then` once no finger is on the page, at once when none is; returns its cancel. */
export function onceFingerLifts(then: () => void): () => void {
  if (!isDown) {
    then()
    return () => {}
  }
  waiting.add(then)
  return () => waiting.delete(then)
}
