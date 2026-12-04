import {
  assertBrowserPasswordAgentMayRead,
  browserPasswordAgentPageBlocked
} from '../../../browser-passwords/browser-password-agent-page-guard'

/**
 * An agent's screencast of a page Orca filled a saved password into: refused to start while the fill
 * blocks the page, and once running, every frame is withheld while one does. Frames are pixels a
 * reply scrub cannot touch, like a screenshot, and a page can draw the value anywhere on them.
 * Returns the check each frame asks, or undefined for a person's viewer, which sees every frame.
 */
export function browserScreencastPasswordGate(
  webContentsId: number,
  agent: boolean
): (() => boolean) | undefined {
  if (!agent) {
    return undefined
  }
  assertBrowserPasswordAgentMayRead(webContentsId, '`screencast`')
  return () => browserPasswordAgentPageBlocked(webContentsId)
}
