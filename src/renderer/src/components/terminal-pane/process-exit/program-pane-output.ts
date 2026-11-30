import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { AgentSignInOutput } from '../../../../../shared/agent-session/lifecycle/launch/agent-sign-in-contract'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

// Panes this window was told run one program; they stay open when it ends. Gone with the window.
const programPanePtyIds = new Set<string>()

export function markProgramPane(ptyId: string): void {
  programPanePtyIds.add(ptyId)
}

export function isProgramPane(ptyId: string): boolean {
  return programPanePtyIds.has(ptyId)
}

function parseOutput(value: unknown): AgentSignInOutput | null {
  if (typeof value !== 'object' || value === null || !('output' in value)) {
    return null
  }
  const output = value.output
  if (
    typeof output === 'object' &&
    output !== null &&
    'exitCode' in output &&
    typeof output.exitCode === 'number' &&
    'data' in output &&
    typeof output.data === 'string' &&
    'cols' in output &&
    typeof output.cols === 'number' &&
    'rows' in output &&
    typeof output.rows === 'number' &&
    'truncated' in output &&
    typeof output.truncated === 'boolean'
  ) {
    return {
      exitCode: output.exitCode,
      data: output.data,
      cols: output.cols,
      rows: output.rows,
      truncated: output.truncated
    }
  }
  return null
}

/** What a finished program pane printed, kept by its host; null while it runs or once closed. */
export async function readProgramPaneOutput(
  target: RuntimeClientTarget,
  ptyId: string
): Promise<AgentSignInOutput | null> {
  try {
    return parseOutput(
      await callRuntimeRpc<unknown>(target, 'terminal.signInAgentOutput', { ptyId })
    )
  } catch {
    return null
  }
}

/** The output as the pane shows it, with the notice for dropped history first. */
export function programPaneOutputText(output: AgentSignInOutput): string {
  return output.truncated ? `(Earlier output was truncated.)\r\n${output.data}` : output.data
}
