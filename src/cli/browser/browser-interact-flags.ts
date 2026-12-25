import type { RuntimeClient } from '../runtime/client'
import { BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY } from '../../shared/browser/runtime/browser-runtime-capabilities'
import {
  getOptionalStringFlagAllowingEmpty,
  getPresentStringFlag,
  getRequiredFiniteNumber
} from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'

function serverSuffix(serverFlag: string | undefined): string {
  return serverFlag ? ` ${serverFlag}` : ''
}

export function positionedMouseButtonIncompatibleMessage(serverFlag?: string): string {
  return `This Orca runtime is too old for positioned mouse down/up. Update Orca on it or run \`orca browser mouse move${serverSuffix(serverFlag)}\` first.`
}

export function atomicMouseClickIncompatibleMessage(serverFlag?: string): string {
  const suffix = serverSuffix(serverFlag)
  return `This Orca runtime is too old for atomic \`orca browser mouse click\`. Update Orca on it or use \`orca browser mouse move${suffix}\`, \`orca browser mouse down${suffix}\`, and \`orca browser mouse up${suffix}\`.`
}

export async function dispatchPositionedMouseButton(options: {
  client: RuntimeClient
  method: 'browser.mouseDown' | 'browser.mouseUp'
  button: string | undefined
  position: { x?: number; y?: number }
  target: { worktree?: string; page?: string; expectUrl?: string }
  runtimeCapabilities: readonly string[] | undefined
  serverFlag?: string
}): Promise<Awaited<ReturnType<RuntimeClient['call']>>> {
  const { client, method, button, position, target, runtimeCapabilities, serverFlag } = options
  if (
    position.x !== undefined &&
    position.y !== undefined &&
    !runtimeCapabilities?.includes(BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY)
  ) {
    // Refuse instead of splitting into separate mouseMove + mouseDown/Up RPCs that can interleave with another agent's move.
    throw new RuntimeClientError(
      'incompatible_runtime',
      positionedMouseButtonIncompatibleMessage(serverFlag)
    )
  }
  return client.call<unknown>(method, { button, ...position, ...target })
}

export function getOptionalElementTargetFlag(
  flags: Map<string, string | boolean>
): string | undefined {
  if (flags.has('element') && flags.has('selector')) {
    throw new RuntimeClientError('invalid_argument', 'Use either --element or --selector, not both')
  }
  const target = getPresentStringFlag(flags, 'element') ?? getPresentStringFlag(flags, 'selector')
  if (target?.startsWith('--')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Element selector cannot start with "--". Use a ref (e.g. @e3), CSS selector, or xpath=//...'
    )
  }
  return target
}

export function getRequiredElementTargetFlag(flags: Map<string, string | boolean>): string {
  const target = getOptionalElementTargetFlag(flags)
  if (target !== undefined) {
    return target
  }
  throw new RuntimeClientError('invalid_argument', 'Missing required --element or --selector')
}

export function getOptionalMousePositionFlags(flags: Map<string, string | boolean>): {
  x?: number
  y?: number
} {
  const hasX = flags.has('x')
  const hasY = flags.has('y')
  if (!hasX && !hasY) {
    return {}
  }
  if (hasX !== hasY) {
    throw new RuntimeClientError('invalid_argument', 'Mouse position requires both --x and --y')
  }
  return {
    x: getRequiredFiniteNumber(flags, 'x'),
    y: getRequiredFiniteNumber(flags, 'y')
  }
}

export function getOptionalMouseClickButtonFlag(
  flags: Map<string, string | boolean>
): 'left' | 'right' | 'middle' | undefined {
  const button = getOptionalStringFlagAllowingEmpty(flags, 'button')?.toLowerCase()
  if (button === undefined || button === 'left' || button === 'right' || button === 'middle') {
    return button
  }
  throw new RuntimeClientError('invalid_argument', '--button must be one of: left, right, middle')
}
