import { isPlainRecord } from '#shared/validation/plain-record'
import type { Point } from '../../cdp/input/cross-site-frame-geometry'
import { ELEMENT_MIDDLE_FUNCTION } from '../../cdp/input/browser-element-functions'
import { runWithoutExpectedPageUrl } from '../../cdp/input/browser-expected-page-url'
import type { AgentBrowserCommandExecutor } from '../command-queue/agent-browser-command-executor'
import type { AgentBrowserExecOptions } from '../helper-process/agent-browser-exec-options'
import type { AgentBrowserElementCalls } from './agent-browser-element-calls'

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

  /** Scrolls to the element if needed. Null in a frame of another site: its points count from there. */
  const findMiddle = async (element: string): Promise<Point | null> => {
    const target = await elementCalls.captureElement(sessionName, element, { pointAtTarget: false })
    const middle = target.captured.sessionId
      ? null
      : await elementCalls.callElementFunction(
          sessionName,
          target,
          element,
          'drag',
          ELEMENT_MIDDLE_FUNCTION
        )
    return isPlainRecord(middle) && typeof middle.x === 'number' && typeof middle.y === 'number'
      ? { x: middle.x, y: middle.y }
      : null
  }
  const pointAt = async (element: string): Promise<Point | null> => {
    // Refuses an element that something covers.
    await run(['hover', element])
    return await findMiddle(element)
  }

  // The target first: one that cannot take the drop has to stop the drag before the press.
  const target = await pointAt(to)
  const start = await pointAt(from)
  if (!target || !start) {
    await run(['drag', from, to])
    return
  }
  try {
    // Finding the middle can scroll once more, so the pointer may not be on it.
    await moveTo(start.x, start.y)
    await run(['mouse', 'down'])
    // The drag must begin while the source is still under the pointer.
    await moveTo(start.x + DRAG_START_PIXELS, start.y)
    const end = (await findMiddle(to)) ?? target
    await moveTo((start.x + end.x) / 2, (start.y + end.y) / 2)
    await moveTo(end.x - 1, end.y - 1)
    await moveTo(end.x, end.y)
    await run(['mouse', 'up'])
  } catch (error) {
    // Off the page, where the release is neither a drop nor a click.
    await runWithoutExpectedPageUrl(async () => {
      await moveTo(-1, -1, { afterInterruption: true })
      await run(['mouse', 'up'], { afterInterruption: true })
    }).catch(() => {})
    throw error
  }
}
