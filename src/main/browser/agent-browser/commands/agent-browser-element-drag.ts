import { isPlainRecord } from '#shared/validation/plain-record'
import { BrowserError } from '../../browser-error'
import type { Point } from '../../cdp/input/cross-site-frame-geometry'
import { ELEMENT_MIDDLE_FUNCTION } from '../../cdp/input/browser-element-functions'
import { runWithoutExpectedPageUrl } from '../../cdp/input/browser-expected-page-url'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import type { AgentBrowserExecOptions } from '../helper-process/agent-browser-exec-options'
import type { AgentBrowserElementCalls, CapturedTarget } from './agent-browser-element-calls'

// Drag libraries wait until the pointer has left the press by a few pixels.
const DRAG_START_PIXELS = 10

/**
 * Presses the source, then scrolls to the target, as a person does. agent-browser's own drag finds
 * both points before it presses, so when the target needs scrolling its press misses the source.
 */
export async function dragElement(
  executor: Pick<AgentBrowserCommandExecutor, 'execAgentBrowser'>,
  elementCalls: AgentBrowserElementCalls,
  sessionName: string,
  from: string,
  to: string
): Promise<void> {
  const run = (args: string[], options?: AgentBrowserExecOptions): Promise<unknown> =>
    executor.execAgentBrowser(sessionName, args, options)
  const moveTo = (x: number, y: number, options?: AgentBrowserExecOptions): Promise<unknown> =>
    run(['mouse', 'move', String(x), String(y)], options)
  const capture = (element: string): Promise<CapturedTarget> =>
    elementCalls.captureElement(sessionName, element, { pointAtTarget: false })
  const findMiddle = async (
    element: string,
    captured: CapturedTarget,
    mayScroll: boolean
  ): Promise<Point & { inView: boolean; reachesPage: boolean }> => {
    const middle = await elementCalls.callElementFunction(
      sessionName,
      captured,
      element,
      'drag',
      ELEMENT_MIDDLE_FUNCTION,
      { args: [mayScroll] }
    )
    if (!isPlainRecord(middle) || typeof middle.x !== 'number' || typeof middle.y !== 'number') {
      throw new BrowserError('browser_error', `Could not resolve ${element} in the page`)
    }
    return {
      x: middle.x,
      y: middle.y,
      inView: middle.inView === true,
      reachesPage: middle.reachesPage === true
    }
  }

  const measure = async (
    mayScrollToSource: boolean
  ): Promise<{
    target: CapturedTarget
    start: Point
    drop: Point & { inView: boolean }
  } | null> => {
    const target = await capture(to)
    const source = await capture(from)
    // Points in a frame of another site or origin count from that frame, not from the page.
    if (target.captured.sessionId || source.captured.sessionId) {
      return null
    }
    const start = await findMiddle(from, source, mayScrollToSource)
    const drop = await findMiddle(to, target, false)
    return start.reachesPage && drop.reachesPage ? { target, start, drop } : null
  }

  const before = await measure(true)
  if (before && !before.drop.inView) {
    // Hover scrolls to the target and refuses a covered one. Not done for a target in view: what it
    // opens on hover may cover the source, and may close too slowly.
    await run(['hover', to])
    await moveTo(-1, -1)
  }
  if (before) {
    await run(['hover', from])
  }
  // Measured again, as the hover may have scrolled or redrawn the page. The target is kept for the
  // whole drag: once it starts, the page may change what the selector matches.
  const places = before && (await measure(false))
  if (!places) {
    await run(['drag', from, to])
    return
  }
  const { target, start, drop } = places
  const distance = Math.hypot(drop.x - start.x, drop.y - start.y)
  const startShare = Math.min(1, DRAG_START_PIXELS / distance)
  try {
    // The page may have moved the source since the hover.
    await moveTo(start.x, start.y)
    await run(['mouse', 'down'])
    // One gesture from here: a slider may write its value into the page's URL while it is dragged.
    await runWithoutExpectedPageUrl(async () => {
      // The drag must begin before the page scrolls, and towards the target: sliders that see a first
      // move across their axis ignore the rest.
      await (distance > 0
        ? moveTo(
            start.x + (drop.x - start.x) * startShare,
            start.y + (drop.y - start.y) * startShare
          )
        : moveTo(start.x + DRAG_START_PIXELS, start.y))
      // The page may make room as the drag begins, which moves the target.
      const end = await findMiddle(to, target, !drop.inView)
      const path = ['--steps', '10', '--duration', '100']
      await run(['mouse', 'move', String(end.x - 1), String(end.y - 1), ...path])
      // The first move over a drop zone only enters it; it accepts the drop on the next one.
      await moveTo(end.x, end.y)
      await run(['mouse', 'up'])
    })
  } catch (error) {
    // Off the page, where the release is neither a drop nor a click.
    await runWithoutExpectedPageUrl(async () => {
      await moveTo(-1, -1, { afterInterruption: true })
      await run(['mouse', 'up'], { afterInterruption: true })
    }).catch(() => {})
    throw error
  }
}
