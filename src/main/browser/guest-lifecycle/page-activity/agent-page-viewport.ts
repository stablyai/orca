import type { WebContents } from 'electron'
import { sendGuestCdpCommand } from '../../cdp/debugger/guest-cdp-command'
import type { RemoteCliBrowserController } from '../../../runtime/desktop-browser-bridge/remote-cli-browser-scope'

export type PageViewportSize = { width: number; height: number }

export type PageActivity = {
  /** Agent commands queued or running; the tab stays marked while any remain. */
  commands: number
  /** An agent command is running now; only its pointer input shows the cursor. */
  executing: boolean
  /** Host-scoped identifier unique to this active window on the page. */
  activityId: string
  /** Bumped on each command execution; fences async viewport reads against later commands. */
  generation: number
  idleTimer: ReturnType<typeof setTimeout> | null
  /** The SSH host whose command marked the page last, if it came through the desktop bridge. */
  controller: RemoteCliBrowserController | null
  /** The chat whose agent marked the page last, when its CLI named one. */
  agentSessionId: string | undefined
}

export const createPageActivity = (
  activityId: string,
  controller: RemoteCliBrowserController | null = null,
  agentSessionId: string | undefined = undefined
): PageActivity => ({
  commands: 0,
  executing: false,
  activityId,
  generation: 0,
  idleTimer: null,
  controller,
  agentSessionId
})

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

// Input points are in the page's CSS px; innerWidth/innerHeight include classic scrollbars,
// matching the webview box the renderer scales against, where clientWidth would not.
export async function readPageViewport(guest: WebContents): Promise<PageViewportSize | null> {
  try {
    const response: unknown = await sendGuestCdpCommand(guest, 'Runtime.evaluate', {
      expression: '[innerWidth, innerHeight]',
      returnByValue: true
    })
    const result =
      response !== null && typeof response === 'object' && 'result' in response
        ? response.result
        : null
    const size =
      result !== null && typeof result === 'object' && 'value' in result ? result.value : null
    if (Array.isArray(size) && isPositiveNumber(size[0]) && isPositiveNumber(size[1])) {
      return { width: size[0], height: size[1] }
    }
  } catch {
    // A page that cannot report its viewport just shows no cursor.
  }
  return null
}

/** Reads fresh viewport geometry (reflecting resize/zoom during move arrival or focus guard) and validates command generation through the grace window. */
export async function resolveAgentPointerViewport<
  TPage extends { executing: boolean; generation: number }
>(args: {
  guest: WebContents
  page: TPage
  commandGeneration: number
  press: boolean
  currentPage: () => TPage | undefined
}): Promise<PageViewportSize | null> {
  const { guest, page, commandGeneration, press, currentPage } = args
  const viewport = await readPageViewport(guest)
  const latest = currentPage()
  if (
    !viewport ||
    latest !== page ||
    latest.generation !== commandGeneration ||
    (!press && !latest.executing)
  ) {
    return null
  }
  return viewport
}

function isPositiveNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0
}
