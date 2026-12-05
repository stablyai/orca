import type { RuntimeTerminalListResultWithoutPreview } from '../../shared/terminal/runtime/runtime-terminal-contracts'
import { getPtyExecutionHost } from '../../shared/terminal/pty/lifecycle/terminal-execution-host'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export async function resolvePtyTerminal(client: RuntimeClient, ptyId: string): Promise<string> {
  if (!ptyId || ptyId.length > 512) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use a PTY ID of 1 to 512 characters from orca terminal list --json.'
    )
  }
  const list = async (fresh: boolean) =>
    (
      await client.call<RuntimeTerminalListResultWithoutPreview>('terminal.list', {
        ptyId,
        limit: 200,
        ...(fresh ? { requireFreshPtyLiveness: true } : {}),
        includeVisualLayouts: false,
        includePreview: false
      })
    ).result
  let result: RuntimeTerminalListResultWithoutPreview | undefined
  try {
    result = await list(true)
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'terminal_liveness_unavailable') {
      throw error
    }
  }
  const host = getPtyExecutionHost(ptyId)
  if (
    !result ||
    (host &&
      host !== 'foreign' &&
      result.hostScope?.omittedHostIds?.includes(host) &&
      !result.terminals.some((terminal) => terminal.ptyId === ptyId && terminal.connected))
  ) {
    result = await list(false)
  }
  // Older hosts may ignore the filter and return a page of unrelated panes.
  const handles = new Set(
    result.terminals
      .filter((terminal) => terminal.ptyId === ptyId && terminal.connected)
      .map((terminal) => terminal.handle)
  )
  if (handles.size > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Multiple terminals have PTY ${ptyId}. Pass one of their handles as --terminal.`,
      {
        nextSteps: Array.from(handles, (handle) => `--terminal ${handle}`)
      }
    )
  }
  const [handle] = handles
  if (result.truncated) {
    throw new RuntimeClientError(
      'terminal_not_found',
      `The terminal list was truncated. List the worktree and pass its terminal handle to target PTY ${ptyId}.`
    )
  }
  if (handle) {
    return handle
  }
  throw new RuntimeClientError(
    'terminal_not_found',
    `No connected terminal has PTY ${ptyId}. Run orca terminal list --json again.`
  )
}
