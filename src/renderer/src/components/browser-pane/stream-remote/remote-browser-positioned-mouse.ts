import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  RemoteBrowserImagePoint,
  RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'
import type { BrowserMouseModifier } from '../../../../../shared/rpc-contract/browser/browser-params'

const MOUSE_RPC_OPTIONS = { timeoutMs: 15_000, suppressFeatureInteraction: true } as const

// Cache per environment whether the host honors inline x/y (echoes `positioned: true`) to halve mouse RTTs.
const positionedButtonSupportByEnv = new Map<string, boolean>()
const positionedWheelSupportByEnv = new Map<string, boolean>()

function isPositionedResult(result: unknown): boolean {
  return (
    result !== null &&
    typeof result === 'object' &&
    'positioned' in result &&
    result.positioned === true
  )
}

export async function sendPositionedMouseButtonRpc(args: {
  target: RemoteBrowserRuntimeTarget
  method: 'browser.mouseDown' | 'browser.mouseUp'
  worktree: string
  pageId: string
  point: RemoteBrowserImagePoint
  button: 'left' | 'middle' | 'right'
  modifiers?: readonly BrowserMouseModifier[]
  onBeforeButton?: () => void
}): Promise<void> {
  const { target, method, worktree, pageId, point, button, modifiers, onBeforeButton } = args
  const base = { worktree, page: pageId }
  const envKey = target.environmentId
  if (positionedButtonSupportByEnv.get(envKey) !== true) {
    await callRuntimeRpc(target, 'browser.mouseMove', { ...base, ...point }, MOUSE_RPC_OPTIONS)
  }
  onBeforeButton?.()
  const result = await callRuntimeRpc(
    target,
    method,
    { ...base, button, modifiers, ...point },
    MOUSE_RPC_OPTIONS
  )
  if (!positionedButtonSupportByEnv.has(envKey)) {
    positionedButtonSupportByEnv.set(envKey, isPositionedResult(result))
  }
}

export async function sendPositionedMouseWheelRpc(args: {
  target: RemoteBrowserRuntimeTarget
  worktree: string
  pageId: string
  point: RemoteBrowserImagePoint
  dx: number
  dy: number
}): Promise<void> {
  const { target, worktree, pageId, point, dx, dy } = args
  const base = { worktree, page: pageId }
  const envKey = target.environmentId
  if (positionedWheelSupportByEnv.get(envKey) !== true) {
    await callRuntimeRpc(target, 'browser.mouseMove', { ...base, ...point }, MOUSE_RPC_OPTIONS)
  }
  const result = await callRuntimeRpc(
    target,
    'browser.mouseWheel',
    { ...base, ...point, dx, dy },
    MOUSE_RPC_OPTIONS
  )
  if (!positionedWheelSupportByEnv.has(envKey)) {
    positionedWheelSupportByEnv.set(envKey, isPositionedResult(result))
  }
}
