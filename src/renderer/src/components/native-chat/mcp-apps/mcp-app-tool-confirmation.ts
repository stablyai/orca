// Per-frame confirmation gate for MCP App tool calls: suppresses background retries for tools
// declined in this frame until the next user interaction in the frame re-arms prompts, and
// serializes overlapping prompts for the same tool so polling retries cannot spam modals.

export const MCP_APP_TOOL_DECLINED_ERROR = 'Declined by the user.'

export type McpAppToolConfirmationOutcome = 'approved' | 'declined' | 'aborted'

export type McpAppToolConfirmationGate = {
  /** Rejects immediately if `name` is currently suppressed after Cancel, or waits while a prompt for it is open. */
  beforeCall: (name: string, signal?: AbortSignal) => Promise<void>
  /** Serializes prompts per tool, records user declines, and suppresses automatic retries until re-armed. */
  confirm: (
    name: string,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ) => Promise<boolean>
  /** Re-arms prompts for previously declined tools after a real user interaction inside the frame. */
  noteUserInteraction: () => void
}

async function waitWithAbort(promise: Promise<void>, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) {
    return false
  }
  if (!signal) {
    await promise
    return true
  }
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<false>((resolve) => {
        onAbort = () => resolve(false)
        signal.addEventListener('abort', onAbort, { once: true })
      })
    ])
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
}

export function createMcpAppToolConfirmationGate(options: {
  frameSignal?: AbortSignal
  ask: (
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ) => Promise<McpAppToolConfirmationOutcome>
}): McpAppToolConfirmationGate {
  const { frameSignal, ask } = options
  const declined = new Set<string>()
  const pending = new Map<string, Promise<void>>()

  const combinedSignal = (signal?: AbortSignal): AbortSignal | undefined =>
    frameSignal && signal ? AbortSignal.any([frameSignal, signal]) : (frameSignal ?? signal)

  const findPending = (keys: readonly string[]): Promise<void> | undefined =>
    keys.map((key) => pending.get(key)).find((entry) => entry !== undefined)

  return {
    beforeCall: async (name, signal) => {
      const effective = combinedSignal(signal)
      if (effective?.aborted || declined.has(name)) {
        throw new Error(MCP_APP_TOOL_DECLINED_ERROR)
      }
      for (let active = pending.get(name); active !== undefined; active = pending.get(name)) {
        if (!(await waitWithAbort(active, effective))) {
          throw new Error(MCP_APP_TOOL_DECLINED_ERROR)
        }
      }
      if (effective?.aborted || declined.has(name)) {
        throw new Error(MCP_APP_TOOL_DECLINED_ERROR)
      }
    },
    confirm: async (name, tool, args, signal) => {
      const effective = combinedSignal(signal)
      const keys = name === tool ? [tool] : [name, tool]
      // Check and claim the per-tool slot before any await so simultaneous calls cannot both prompt.
      for (let active = findPending(keys); active !== undefined; active = findPending(keys)) {
        if (!(await waitWithAbort(active, effective))) {
          return false
        }
      }
      if (effective?.aborted || keys.some((key) => declined.has(key))) {
        return false
      }
      const gate = Promise.withResolvers<void>()
      for (const key of keys) {
        pending.set(key, gate.promise)
      }
      try {
        const outcome = await ask(tool, args, signal)
        if (outcome === 'declined') {
          for (const key of keys) {
            declined.add(key)
          }
        }
        return outcome === 'approved'
      } finally {
        for (const key of keys) {
          if (pending.get(key) === gate.promise) {
            pending.delete(key)
          }
        }
        gate.resolve()
      }
    },
    noteUserInteraction: () => {
      declined.clear()
    }
  }
}
