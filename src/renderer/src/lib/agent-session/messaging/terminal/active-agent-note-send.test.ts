import { afterEach, expect, it, vi } from 'vitest'
import { installAgentPolicy } from '../../../../../../shared/orca-profiles/managed-device-policy'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type * as WorktreeRuntimeOwner from '@/lib/workspace/ownership/worktree-runtime-owner'
import { sendMessageToAgent } from '../agent-message-send'
import { activeAgentNotesSendFailureMessage } from './active-agent-note-send-result'

const { rpc, owner } = vi.hoisted(() => ({ rpc: vi.fn(), owner: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', async (original) => ({
  ...(await original<typeof WorktreeRuntimeOwner>()),
  runtimeEnvironmentIdOrLocalUnlessTwin: owner
}))
vi.mock('../paste/agent-paste-enter-delay', () => ({
  resolvePasteIngestHostPlatform: () => 'linux',
  waitForAgentPasteEnterDelay: async () => {}
}))

const policy = { allowedAgents: ['claude'], allowedPermissionModes: ['ask'] } as const
const terminal = {
  tabId: 'tab',
  leafId: '00000000-0000-4000-8000-000000000001',
  handle: 'target',
  ptyId: 'pty',
  incarnationId: 'incarnation',
  writable: true
}
const ready = { agentStatus: { isRunningAgent: true, status: 'idle' } }
const accepted = { send: { accepted: true } }

function runtimeError(code: string) {
  return new RuntimeRpcCallError({ id: 'rpc', ok: false, error: { code, message: code } })
}

function send(
  environmentId: string | null = 'paired',
  agent: string | null = 'claude',
  ptyId?: string | null
) {
  owner.mockReturnValue(environmentId)
  const pty = environmentId ? toRemoteRuntimePtyId(terminal.handle, environmentId) : terminal.ptyId
  return sendMessageToAgent({
    worktreeId: 'repo::/work',
    target: {
      kind: 'terminal',
      tabId: terminal.tabId,
      leafId: terminal.leafId,
      ptyId: ptyId === undefined ? pty : ptyId,
      agent
    },
    prompt: 'Review this change'
  })
}

function writes() {
  return rpc.mock.calls
    .filter(([, method]) => method === 'terminal.send')
    .map(([target, , params]) => ({ target, params }))
}

afterEach(() => {
  installAgentPolicy(undefined)
  rpc.mockReset()
  owner.mockReset()
})

it.each(['missing status method', 'missing managed incarnation'])(
  'requires a host update before pasting: %s',
  async (missing) => {
    if (missing === 'missing status method') {
      rpc
        .mockResolvedValueOnce({ terminals: [terminal] })
        .mockRejectedValueOnce(runtimeError('method_not_found'))
    } else {
      installAgentPolicy(policy)
      rpc.mockResolvedValueOnce({ terminals: [{ ...terminal, incarnationId: undefined }] })
    }
    const result = await send()
    expect(result).toEqual({ status: 'host-update-required', code: 'host-guarded-send-missing' })
    expect(activeAgentNotesSendFailureMessage(result.status, { explicitTarget: true })).toContain(
      "Update Orca on the selected agent's host"
    )
    expect(activeAgentNotesSendFailureMessage(result.status, { subject: 'selection' })).toBe(
      'Update Orca on this host to send to this agent'
    )
    expect(writes()).toEqual([])
  }
)

it('does not redirect a managed send to a replacement pane or guess missing identity', async () => {
  installAgentPolicy(policy)
  rpc
    .mockResolvedValueOnce({ terminals: [{ ...terminal, handle: 'replacement' }] })
    .mockResolvedValue({ terminals: [terminal] })
  for (const result of [
    await send(),
    await send('paired', null),
    await send('paired', 'claude', null)
  ]) {
    expect(result).toEqual({ status: 'no-active-terminal', code: 'no-inventory-match' })
  }
  expect(writes()).toEqual([])
})

it('still refuses a disallowed agent even on a modern paired host', async () => {
  installAgentPolicy(policy)
  expect(await send('paired', 'codex')).toEqual({
    status: 'not-writable',
    code: 'session-send-refused'
  })
  expect(writes()).toEqual([])
})

it('distinguishes a non-writable managed terminal from a missing one', async () => {
  installAgentPolicy(policy)
  rpc.mockResolvedValueOnce({ terminals: [{ ...terminal, writable: false }] })
  expect(await send()).toEqual({ status: 'not-writable', code: 'terminal_not_writable' })
  expect(writes()).toEqual([])
})

it.each([
  'terminal_handle_stale',
  'terminal_exited',
  'terminal_gone',
  'no_active_terminal',
  'terminal_not_writable'
])('preserves the pre-paste refusal %s', async (code) => {
  rpc.mockResolvedValueOnce({ terminals: [terminal] }).mockRejectedValueOnce(runtimeError(code))
  expect(await send()).toEqual({
    status: code === 'terminal_not_writable' ? 'not-writable' : 'no-active-terminal',
    code
  })
  expect(writes()).toEqual([])
})

it.each(['readiness', 'enter'])('never repeats the paste after losing %s', async (stage) => {
  rpc
    .mockResolvedValueOnce({ terminals: [terminal] })
    .mockResolvedValueOnce(ready)
    .mockResolvedValueOnce(accepted)
  if (stage === 'enter') {
    rpc.mockResolvedValueOnce(ready).mockRejectedValueOnce(runtimeError('runtime_timeout'))
  } else {
    rpc.mockRejectedValueOnce(runtimeError('method_not_found'))
  }
  expect(await send()).toMatchObject({ status: 'partial-submit-failed' })
  const paste = { params: { text: '\x1b[200~Review this change\x1b[201~' } }
  expect(writes()).toMatchObject(stage === 'enter' ? [paste, { params: { enter: true } }] : [paste])
  expect(writes().filter(({ params }) => params.text !== undefined)).toHaveLength(1)
})

it.each([
  { environmentId: null, managed: false },
  { environmentId: null, managed: true },
  { environmentId: 'paired', managed: false },
  { environmentId: 'paired', managed: true }
])(
  'guards both writes to $environmentId (managed: $managed)',
  async ({ environmentId, managed }) => {
    if (managed) {
      installAgentPolicy(policy)
    }
    rpc
      .mockResolvedValueOnce({ terminals: [terminal] })
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(accepted)
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(accepted)
    expect(await send(environmentId)).toEqual({ status: 'sent' })
    const target = environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }
    const guard = {
      terminal: 'target',
      expectedAgent: 'claude',
      expectedIncarnationId: 'incarnation',
      requireAgentStatus: 'sendable'
    }
    expect(writes()).toMatchObject([
      { target, params: { ...guard, text: '\x1b[200~Review this change\x1b[201~' } },
      { target, params: { ...guard, enter: true } }
    ])
  }
)
