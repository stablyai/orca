import { randomUUID } from 'node:crypto'
import type { PluginHostCallScope } from '../workers/host-api/plugin-host-call-scope'

type TerminalJump = {
  requestId: string
  senderId: number
  selected: boolean
  focused: boolean
  active(): boolean
  cancel(): void
}

let current: TerminalJump | undefined

export function beginTerminalJump(
  senderId: number,
  scope: PluginHostCallScope,
  timeoutMs: number
): TerminalJump {
  const requestId = randomUUID()
  const jump = {
    requestId,
    senderId,
    selected: false,
    focused: false,
    active(): boolean {
      if (current !== jump || scope.signal?.aborted) {
        return false
      }
      try {
        scope.assertActive()
        return true
      } catch {
        return false
      }
    },
    cancel(): void {
      clearTimeout(timer)
      if (current === jump) {
        current = undefined
      }
    }
  }
  const timer = setTimeout(jump.cancel, timeoutMs)
  timer.unref()
  current?.cancel()
  current = jump
  return jump
}

export function authorizeTerminalJump(
  senderId: number,
  requestId: unknown,
  effect: unknown
): boolean {
  const jump = current
  if (!jump || jump.senderId !== senderId || jump.requestId !== requestId || !jump.active()) {
    return false
  }
  // Once selection commits, a newer jump can suppress focus and reveal but cannot undo selection.
  if (effect === 'select' && !jump.selected) {
    jump.selected = true
    return true
  }
  if (effect === 'focus' && jump.selected && !jump.focused) {
    jump.focused = true
    return true
  }
  return false
}
