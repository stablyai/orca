import { expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { sendNotesToActiveAgentSession } from './active-agent-note-send'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      tabsByWorktree: {},
      terminalLayoutsByTabId: {}
    })
  }
}))
vi.mock('../paste/agent-paste-draft', () => ({}))

it('does not report a follow-up as sent while the terminal agent cannot accept input', async () => {
  let busy = false
  let composer = ''
  const received: string[] = []
  vi.mocked(callRuntimeRpc).mockImplementation(async (_target, method, params) => {
    switch (method) {
      case 'terminal.list':
        return { terminals: [{ handle: 'handle', tabId: 'tab', leafId: 'leaf' }] }
      case 'terminal.agentStatus':
        return { agentStatus: { isRunningAgent: true, status: busy ? 'working' : 'idle' } }
      case 'terminal.wait':
        return { wait: { status: 'running', satisfied: !busy } }
      case 'terminal.send': {
        if (!params || typeof params !== 'object') {
          throw new Error('Missing terminal input')
        }
        // The PTY accepts bytes even while the TUI ignores them.
        if (!busy && 'text' in params && typeof params.text === 'string') {
          composer = params.text
        }
        if (!busy && 'enter' in params && params.enter === true && composer) {
          received.push(composer)
          composer = ''
          busy = true
        }
        return { send: { accepted: true } }
      }
      default:
        throw new Error(`Unexpected RPC: ${method}`)
    }
  })

  const send = (prompt: string) =>
    sendNotesToActiveAgentSession({
      worktreeId: 'worktree',
      noteTarget: { tabId: 'tab', leafId: 'leaf' },
      prompt
    })
  expect((await send('First note')).status).toBe('sent')
  expect((await send('Second note')).status).toBe('not-ready')
  busy = false
  expect((await send('Second note')).status).toBe('sent')
  expect(received).toEqual(['\x1b[200~First note\x1b[201~', '\x1b[200~Second note\x1b[201~'])
})
