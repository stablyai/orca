import { expect, it, vi } from 'vitest'
import { AGENT_CONVERSATION_HANDLERS } from './agent-conversations'

it('prints a terminal agent handle in agent show output', async () => {
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(' '))
  })

  await AGENT_CONVERSATION_HANDLERS['agent show']!({
    flags: new Map([['id', 'orca_session_id:session-1']]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only reads call and environmentSelector
    client: {
      call: async () => ({
        id: 'rpc-1',
        ok: true,
        result: {
          orcaSessionId: 'session-1',
          kind: 'terminal',
          places: [
            {
              orcaSessionId: 'session-1',
              kind: 'terminal',
              agent: 'claude',
              state: 'working',
              worktreeId: 'worktree-1',
              workspace: 'demo',
              paneKey: 'tab-1:leaf-1',
              terminalHandle: 'term_abc123',
              title: 'Demo',
              lastAssistantMessage: 'Working',
              updatedAt: 1
            }
          ]
        }
      }),
      environmentSelector: undefined
    } as never,
    cwd: '/',
    json: false
  })

  expect(lines.join('\n')).toContain('terminal: term_abc123')
  vi.restoreAllMocks()
})
