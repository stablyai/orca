import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { PLUGIN_WORKSPACE_TERMINAL_LIMIT } from '../../../../shared/plugins/workers/plugin-host-api-workspace-context'
import {
  pluginWorkspaceTerminal,
  type PluginWorkspaceTerminal
} from './plugin-workspace-projection'

// Under the 2 s the workspace context is polled at, so a slow server costs one empty read.
const PAIRED_TERMINAL_CALL_TIMEOUT_MS = 1500

export type PluginPairedEnvironmentCall = (
  environmentId: string,
  method: string,
  params: unknown,
  timeoutMs: number
) => Promise<unknown>

// The parts of a runtime's `terminal.list` answer a host method reads; anything else is dropped.
export const terminalListAnswer = lazyZodSchema(() =>
  z.object({
    terminals: z.array(
      z.object({
        handle: z.string(),
        title: z.string().nullable(),
        paneTitle: z.string().optional(),
        recordedPaneKey: z.string().optional(),
        tabId: z.string().optional(),
        leafId: z.string().optional()
      })
    ),
    totalCount: z.number().optional(),
    truncated: z.boolean().optional()
  })
)

/** The paired server's environment id when the host is one; undefined for this machine. */
export function pairedEnvironmentId(executionHostId: string | undefined): string | undefined {
  const host = parseExecutionHostId(executionHostId)
  return host?.kind === 'runtime' ? host.environmentId : undefined
}

/** What the paired server itself lists for a workspace's terminals. */
export async function listPairedTerminalAnswer(
  call: PluginPairedEnvironmentCall,
  environmentId: string,
  worktreeId: string
): Promise<z.output<typeof terminalListAnswer>> {
  try {
    const answer = await call(
      environmentId,
      'terminal.list',
      {
        worktree: `id:${worktreeId}`,
        limit: PLUGIN_WORKSPACE_TERMINAL_LIMIT,
        includeVisualLayouts: false,
        includePreview: false
      },
      PAIRED_TERMINAL_CALL_TIMEOUT_MS
    )
    return terminalListAnswer.parse(answer)
  } catch (error) {
    console.warn('[plugins] could not list the terminals of a paired server workspace:', error)
    throw error
  }
}

/** The paired server's terminals for a workspace, as the local listing gives them. */
export async function listPairedTerminals(
  call: PluginPairedEnvironmentCall,
  environmentId: string,
  worktreeId: string
): Promise<PluginWorkspaceTerminal[]> {
  const { terminals } = await listPairedTerminalAnswer(call, environmentId, worktreeId)
  return terminals.slice(0, PLUGIN_WORKSPACE_TERMINAL_LIMIT).map(pluginWorkspaceTerminal)
}

const terminalSendAnswer = lazyZodSchema(() =>
  z.object({ send: z.object({ accepted: z.boolean() }) })
)

/** Types into a terminal on the paired server; the caller has already checked it is the focused workspace's. */
export async function sendPairedTerminalText(
  call: PluginPairedEnvironmentCall,
  environmentId: string,
  terminalId: string,
  action: { text: string; enter: boolean }
): Promise<{ accepted: boolean }> {
  const answer = await call(
    environmentId,
    'terminal.send',
    { terminal: terminalId, text: action.text, enter: action.enter },
    PAIRED_TERMINAL_CALL_TIMEOUT_MS
  )
  return { accepted: terminalSendAnswer.parse(answer).send.accepted }
}
