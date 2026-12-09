import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { BrowserError } from '../../../browser/browser-error'
import { assertFinitePointerValues } from '../../../browser/cdp/input/cdp-pointer-input'
import {
  cdpPointerButtonMask,
  normalizeCdpMouseButton,
  normalizeCdpPointerButton
} from '../../../browser/cdp/input/cdp-pointer-targets'
import {
  extractBatchSteps,
  parseBatchStepTokens,
  resolveBatchOutcomeTokens
} from '../../../browser/agent-browser/observation/agent-browser-snapshot-dom-fallback'
import { agentBrowserError, type AgentBrowserStep } from './external-chromium-browser-session'
import type { PageInputSession } from './external-chromium-page-input'
import type { ExternalChromiumPageCdpSender } from './external-chromium-page-cdp'

export type ExternalChromiumHeldButtonsState = { mask: number }

export type ExternalChromiumCdpContext = {
  withPageCdp: <T>(run: (send: ExternalChromiumPageCdpSender) => Promise<T>) => Promise<T>
  verifyExpectedUrl?: () => Promise<void>
  heldButtons?: ExternalChromiumHeldButtonsState
  childFrameScoped?: boolean
}

function assertStepSucceeded(step: AgentBrowserStep | undefined): void {
  if (!step?.success) {
    throw agentBrowserError(step?.error)
  }
}

export async function runExternalChromiumMouseInput(
  session: PageInputSession,
  method: string,
  params: Record<string, unknown>,
  cdpContext?: ExternalChromiumCdpContext
): Promise<unknown> {
  if (method === 'browserMouseClick') {
    if (params.radius != null || (Array.isArray(params.modifiers) && params.modifiers.length > 0)) {
      throw new BrowserError(
        'browser_command_unavailable',
        'browserMouseClick with radius or modifiers is not supported by this browser provider.'
      )
    }
    const x = Number(params.x)
    const y = Number(params.y)
    assertFinitePointerValues({ x, y })
    const button = normalizeCdpMouseButton(
      typeof params.button === 'string' ? params.button : undefined
    )
    const heldButtons = readHeldButtons(cdpContext)
    const buttonMask = cdpPointerButtonMask(button)
    if ((heldButtons & buttonMask) !== 0) {
      throw new BrowserError(
        'invalid_argument',
        `Mouse button ${button} is already pressed; release it before clicking.`
      )
    }
    if (typeof params.expectUrl === 'string' && cdpContext?.verifyExpectedUrl) {
      await dispatchGuardedCdpMouseClick(session, cdpContext, x, y, button, heldButtons)
    } else {
      const steps = await session.runSteps(
        [
          ['mouse', 'move', String(x), String(y)],
          ['mouse', 'down', button],
          ['mouse', 'up', button]
        ],
        { bail: true }
      )
      steps.forEach(assertStepSucceeded)
    }
    return { clicked: { x, y, button, adjusted: false, handled: false } }
  }
  if (method !== 'browserMouseDown' && method !== 'browserMouseUp') {
    return null
  }
  if (Array.isArray(params.modifiers) && params.modifiers.length > 0) {
    throw new BrowserError(
      'browser_command_unavailable',
      `${method} with modifiers is not supported by this browser provider.`
    )
  }
  const hasX = params.x !== undefined
  const hasY = params.y !== undefined
  if (hasX !== hasY) {
    throw new BrowserError('invalid_argument', 'Pointer input requires both x and y.')
  }
  const action = method === 'browserMouseDown' ? 'down' : 'up'
  const buttonArgs = typeof params.button === 'string' ? [params.button] : []
  if (!hasX) {
    await session.run(['mouse', action, ...buttonArgs])
    updateHeldButtons(cdpContext, method, params.button)
    return method === 'browserMouseDown' ? { pressed: true } : { released: true }
  }
  const x = Number(params.x)
  const y = Number(params.y)
  assertFinitePointerValues({ x, y })
  if (typeof params.expectUrl === 'string') {
    await session.run(['mouse', 'move', String(x), String(y)])
    await session.run(['mouse', action, ...buttonArgs])
  } else {
    const steps = await session.runSteps(
      [
        ['mouse', 'move', String(x), String(y)],
        ['mouse', action, ...buttonArgs]
      ],
      { bail: true }
    )
    steps.forEach(assertStepSucceeded)
  }
  updateHeldButtons(cdpContext, method, params.button)
  return method === 'browserMouseDown'
    ? { pressed: true, positioned: true }
    : { released: true, positioned: true }
}

function readHeldButtons(cdpContext?: ExternalChromiumCdpContext): number {
  return cdpContext?.heldButtons?.mask ?? 0
}

function updateHeldButtons(
  cdpContext: ExternalChromiumCdpContext | undefined,
  method: 'browserMouseDown' | 'browserMouseUp',
  button: unknown
): void {
  if (!cdpContext?.heldButtons) {
    return
  }
  const normalized = normalizeCdpPointerButton(typeof button === 'string' ? button : undefined)
  const mask = cdpPointerButtonMask(normalized)
  cdpContext.heldButtons.mask =
    method === 'browserMouseDown'
      ? cdpContext.heldButtons.mask | mask
      : cdpContext.heldButtons.mask & ~mask
}

/** Keeps session-wide held-button tracking in sync after passthrough `exec mouse down|up` (including batch steps). */
export function updateHeldButtonsFromPassthroughExec(
  heldButtons: ExternalChromiumHeldButtonsState,
  command: readonly string[],
  result?: unknown
): void {
  const applyTokens = (tokens: readonly string[]): void => {
    if (tokens[0] !== 'mouse' || (tokens[1] !== 'down' && tokens[1] !== 'up')) {
      return
    }
    const mask = cdpPointerButtonMask(normalizeCdpPointerButton(tokens[2]))
    heldButtons.mask = tokens[1] === 'down' ? heldButtons.mask | mask : heldButtons.mask & ~mask
  }
  if (command[0] === 'mouse') {
    applyTokens(command)
    return
  }
  if (command[0] !== 'batch') {
    return
  }
  const { rawSteps, nonEmptySteps } = extractBatchSteps(command)
  const outcomes = Array.isArray(result) ? result : undefined
  if (outcomes) {
    for (let i = 0; i < outcomes.length; i += 1) {
      const outcome = outcomes[i]
      if (!isRecord(outcome) || outcome.success !== true) {
        continue
      }
      applyTokens(resolveBatchOutcomeTokens(outcome, i, rawSteps, nonEmptySteps))
    }
    return
  }
  for (const step of nonEmptySteps) {
    applyTokens(parseBatchStepTokens(step))
  }
}

// Move via agent-browser first so its cursor stays in sync, then press/release via CDP preserving held buttons.
async function dispatchGuardedCdpMouseClick(
  session: PageInputSession,
  cdpContext: ExternalChromiumCdpContext,
  x: number,
  y: number,
  button: 'left' | 'right' | 'middle',
  heldButtons: number
): Promise<void> {
  const verifyUrl = cdpContext.verifyExpectedUrl
  if (!verifyUrl) {
    return
  }
  const mask = cdpPointerButtonMask(button)
  // session already verifies expectUrl before moving and updates agent-browser's saved cursor to (x, y).
  await session.run(['mouse', 'move', String(x), String(y)])
  await cdpContext.withPageCdp(async (send) => {
    await verifyUrl()
    try {
      await send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button,
        buttons: heldButtons | mask,
        modifiers: 0,
        clickCount: 1
      })
      await verifyUrl()
      await send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button,
        buttons: heldButtons,
        modifiers: 0,
        clickCount: 1
      })
    } catch (error) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: -1,
        y: -1,
        button: 'none',
        buttons: heldButtons,
        modifiers: 0,
        clickCount: 0
      }).catch(() => {})
      // Release any pointer capture taken on pointerdown without breaking another held drag.
      if (heldButtons === 0) {
        await send('Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: -1,
          y: -1,
          button: 'none',
          buttons: 0,
          modifiers: 0
        }).catch(() => {})
      }
      throw error
    }
  })
}
