import { writeRemoteStreamedClipboardText } from './run-remote-browser-clipboard-command'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { observedRuntimeEnvironmentRuntimeId } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import type {
  RemoteBrowserImagePoint,
  RemoteBrowserRuntimeTarget
} from './remote-browser-page-input-model'
import type { BrowserMouseModifier } from '#shared/rpc-contract/browser/browser-params'

const MOUSE_RPC_OPTIONS = { timeoutMs: 15_000, suppressFeatureInteraction: true } as const

// Cache per host runtime instance whether the host honors inline x/y (echoes `positioned: true`) to halve mouse RTTs.
const positionedButtonSupportByHost = new Map<string, boolean>()
const positionedWheelSupportByHost = new Map<string, boolean>()

function hostRuntimeCacheKey(environmentId: string): string {
  return `${environmentId}:${observedRuntimeEnvironmentRuntimeId(environmentId) ?? ''}`
}

/** False on older hosts, which need a mouseMove before each wheel, and until this runtime has answered one. */
export function hostPositionsWheel(environmentId: string): boolean {
  return (
    observedRuntimeEnvironmentRuntimeId(environmentId) !== undefined &&
    positionedWheelSupportByHost.get(hostRuntimeCacheKey(environmentId)) === true
  )
}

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
  shouldWriteClipboard?: () => boolean
  onCopied?: (text: string) => void
}): Promise<void> {
  const { target, method, worktree, pageId, point, button, modifiers, onBeforeButton } = args
  const base = { worktree, page: pageId }
  const cacheKey = hostRuntimeCacheKey(target.environmentId)
  if (positionedButtonSupportByHost.get(cacheKey) !== true) {
    await callRuntimeRpc(target, 'browser.mouseMove', { ...base, ...point }, MOUSE_RPC_OPTIONS)
  }
  onBeforeButton?.()
  const captureClipboard = button === 'left' && args.shouldWriteClipboard?.() === true
  const result = await callRuntimeRpc(
    target,
    method,
    {
      ...base,
      button,
      modifiers,
      ...point,
      ...(captureClipboard ? { captureClipboard: true } : {})
    },
    MOUSE_RPC_OPTIONS
  )
  // An off-page cancellation reports cancelled instead of positioned.
  if (method === 'browser.mouseDown') {
    positionedButtonSupportByHost.set(cacheKey, isPositionedResult(result))
  }
  if (captureClipboard && args.shouldWriteClipboard?.()) {
    await writeRemoteStreamedClipboardText(result, args.onCopied)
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
  const cacheKey = hostRuntimeCacheKey(target.environmentId)
  if (!hostPositionsWheel(target.environmentId)) {
    await callRuntimeRpc(target, 'browser.mouseMove', { ...base, ...point }, MOUSE_RPC_OPTIONS)
  }
  const result = await callRuntimeRpc(
    target,
    'browser.mouseWheel',
    { ...base, ...point, dx, dy },
    MOUSE_RPC_OPTIONS
  )
  positionedWheelSupportByHost.set(cacheKey, isPositionedResult(result))
}
