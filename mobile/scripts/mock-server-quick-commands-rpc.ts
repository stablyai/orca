import {
  applyTerminalQuickCommandMutation,
  type TerminalQuickCommandMutation
} from '../../src/shared/terminal/quick-commands/terminal-quick-commands'
import type { TerminalQuickCommand } from '../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import type { RpcRequest, RpcResponse } from './mock-server-rpc-handlers'

type Respond = (response: RpcResponse) => void
type Success = (id: string, result: unknown) => RpcResponse

const INITIAL_QUICK_COMMANDS: readonly TerminalQuickCommand[] = [
  {
    id: 'qc-codex-review',
    label: 'codex review',
    action: 'agent-prompt',
    agent: 'codex',
    prompt: 'please review this diff for correctness and edge cases.',
    scope: { type: 'global' }
  },
  {
    id: 'qc-dev-server',
    label: 'dev server',
    action: 'terminal-command',
    command: 'pnpm dev',
    appendEnter: true,
    scope: { type: 'global' }
  },
  {
    id: 'qc-release-notes',
    label: 'release notes',
    action: 'agent-prompt',
    agent: 'claude',
    prompt: 'Draft release notes for this branch:\n- user-facing changes first\n- one line each',
    scope: { type: 'global' }
  },
  {
    id: 'qc-explain-test',
    label: 'explain failing test',
    action: 'agent-prompt',
    agent: 'claude',
    prompt: 'explain why the failing test fails and propose the smallest fix.',
    scope: { type: 'repo', repoId: 'repo-1' }
  }
]

// Mutable commands let mock-backed mobile sheet add/edit/delete like a paired desktop.
let fakeQuickCommands: TerminalQuickCommand[] = [...INITIAL_QUICK_COMMANDS]

export function resetMockQuickCommands(): void {
  fakeQuickCommands = [...INITIAL_QUICK_COMMANDS]
}

export function handleMockQuickCommandsRequest(
  request: RpcRequest,
  respond: Respond,
  success: Success
): boolean {
  switch (request.method) {
    case 'settings.getTerminalQuickCommands':
      respond(success(request.id, { terminalQuickCommands: fakeQuickCommands }))
      return true

    case 'settings.updateTerminalQuickCommands': {
      const updates = (request.params ?? {}) as { mutation?: TerminalQuickCommandMutation }
      if (updates.mutation) {
        fakeQuickCommands = applyTerminalQuickCommandMutation(fakeQuickCommands, updates.mutation)
      }
      respond(success(request.id, { terminalQuickCommands: fakeQuickCommands }))
      return true
    }

    default:
      return false
  }
}
