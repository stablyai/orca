type Outcome = 'approved' | 'declined' | 'aborted'

async function waitForPrompt(pending: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return pending
  }
  if (signal.aborted) {
    return
  }
  let onAbort = (): void => {}
  try {
    await Promise.race([
      pending,
      new Promise<void>((resolve) => {
        onAbort = resolve
        signal.addEventListener('abort', onAbort, { once: true })
      })
    ])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** Cancel blocks automatic retries in this document until the next trusted interaction. */
export function createMcpAppToolConfirmationGate(options: {
  frameSignal?: AbortSignal
  ask: (tool: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<Outcome>
}) {
  const declined = new Map<string, number>()
  const pending = new Map<string, Promise<void>>()
  return {
    noteUserInteraction: (at = performance.timeOrigin + performance.now()): void => {
      for (const [tool, declinedAt] of declined) {
        if (at > declinedAt) {
          declined.delete(tool)
        }
      }
    },
    confirm: async (
      tool: string,
      args: Record<string, unknown>,
      requestSignal?: AbortSignal
    ): Promise<boolean> => {
      const signal =
        options.frameSignal && requestSignal
          ? AbortSignal.any([options.frameSignal, requestSignal])
          : (options.frameSignal ?? requestSignal)
      for (
        let active = pending.get(tool);
        active !== undefined && !signal?.aborted;
        active = pending.get(tool)
      ) {
        await waitForPrompt(active, signal)
      }
      if (signal?.aborted || declined.has(tool)) {
        return false
      }
      const done = Promise.withResolvers<void>()
      pending.set(tool, done.promise)
      try {
        const outcome = await options.ask(tool, args, signal)
        if (signal?.aborted) {
          return false
        }
        if (outcome === 'declined') {
          declined.set(tool, performance.timeOrigin + performance.now())
        }
        return outcome === 'approved'
      } finally {
        pending.delete(tool)
        done.resolve()
      }
    }
  }
}
