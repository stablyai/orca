import type { WebContents } from 'electron'

export const DEBUGGER_COMMAND_TIMEOUT_MS = 8_000

export function sendDebuggerCommand(
  dbg: WebContents['debugger'],
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = DEBUGGER_COMMAND_TIMEOUT_MS
): Promise<unknown> {
  return runDebuggerCommandWithTimeout(method, () => dbg.sendCommand(method, params), timeoutMs)
}

export async function runDebuggerCommandWithTimeout(
  method: string,
  send: () => Promise<unknown>,
  timeoutMs = DEBUGGER_COMMAND_TIMEOUT_MS
): Promise<unknown> {
  if (timeoutMs <= 0) {
    throw new Error(`Timed out while running ${method}.`)
  }
  let timeout: ReturnType<typeof setTimeout> | null = null
  try {
    return await Promise.race([
      Promise.resolve().then(send),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          reject(new Error(`Timed out while running ${method}.`))
        }, timeoutMs)
      })
    ])
  } finally {
    if (timeout) {
      clearTimeout(timeout)
    }
  }
}
