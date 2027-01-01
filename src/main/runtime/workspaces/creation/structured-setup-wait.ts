import type { CreateWorktreeResult } from '#shared/worktree/create-types'

const STRUCTURED_SETUP_WAIT_TIMEOUT_MS = 60_000

type SetupCompletionWait = {
  waitForSetupTerminalCompletion(
    handle: string,
    signal?: AbortSignal
  ): Promise<{ exitCode: number | null }>
}

export async function waitForStructuredSetup(
  workspaceCreation: SetupCompletionWait,
  receipt: CreateWorktreeResult['setupReceipt']
): Promise<void> {
  if (
    !receipt ||
    receipt.startupPolicy !== 'wait-for-setup' ||
    receipt.state !== 'running' ||
    !receipt.terminalHandle
  ) {
    return
  }
  await waitForStructuredSetupTerminal(workspaceCreation, receipt.terminalHandle)
}

export async function waitForStructuredSetupTerminal(
  workspaceCreation: SetupCompletionWait,
  terminalHandle: string
): Promise<void> {
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      workspaceCreation.waitForSetupTerminalCompletion(terminalHandle, abort.signal),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          abort.abort(new Error('structured_setup_wait_timeout'))
          resolve()
        }, STRUCTURED_SETUP_WAIT_TIMEOUT_MS)
      })
    ])
  } catch {
    // Setup completion is evidence, not a reason to strand a launch when the PTY disappears.
  } finally {
    clearTimeout(timer)
  }
}
