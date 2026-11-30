import { expect, it, vi } from 'vitest'
import { createWindowsHookRootEvidenceReader } from './windows-hook-root-evidence'
import { previewHookPresence } from '../../../shared/agent-hook-listener/presence/agent-hook-presence-transition'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'

vi.mock('../../windows/windows-process-table', () => ({
  readWindowsProcessIdentityTable: async () => [
    { pid: 100, ppid: 1, name: 'pwsh.exe', creationTimeMs: 1000 },
    { pid: 200, ppid: 100, name: 'claude.exe', creationTimeMs: 2000 },
    { pid: 300, ppid: 200, name: 'claude.exe', creationTimeMs: 3000 }
  ],
  readWindowsProcessIdentityTableFresh: async () => []
}))

it('binds an empty Windows owner slot to the pane child, never its nested agent or a reused PID', async () => {
  const read = createWindowsHookRootEvidenceReader(async () => ({ pid: 100, incarnation: 'pty-a' }))
  const hook = (pid: number, startTime: string, ended = false): AgentHookEventPayload =>
    ({
      paneKey: 'pane-a',
      connectionId: null,
      payload: { agentType: 'claude', state: 'working' },
      providerSession: { key: 'session_id', id: 'same-session' },
      agentPresence: {
        agent: 'claude',
        process: { pid, platform: 'win32', startTime },
        ...(ended ? { ended: true } : {})
      }
    }) as AgentHookEventPayload
  const evidence = (event: AgentHookEventPayload) =>
    read({
      paneKey: event.paneKey,
      worktreeId: undefined,
      agent: 'claude',
      process: event.agentPresence!.process!
    })
  const nested = hook(300, '3000')
  const nestedProof = await evidence(nested)
  expect(nestedProof?.verdict).toBe('unattached')
  expect(
    previewHookPresence(nested, undefined, true, false, nestedProof?.verdict).transitioned
      ?.agentPresence?.process
  ).toBeUndefined()
  const parent = hook(200, '2000')
  const proof = await evidence(parent)
  expect(proof).toEqual({ verdict: 'root', binding: 'pty-a' })
  const owner = previewHookPresence(parent, undefined, true, false, proof?.verdict).transitioned!
  expect(owner.agentPresence?.process).toEqual(parent.agentPresence?.process)
  expect(previewHookPresence(hook(300, '3000', true), owner, true, false, 'nested').exited).toBe(
    false
  )
  const reused = hook(200, '2001')
  const reusedProof = await evidence(reused)
  expect(reusedProof?.verdict).toBe('unattached')
  expect(
    previewHookPresence(reused, undefined, true, false, reusedProof?.verdict).transitioned
      ?.agentPresence?.process
  ).toBeUndefined()
  expect(
    previewHookPresence(parent, undefined, true, false, 'unknown').transitioned?.agentPresence
      ?.process
  ).toBeUndefined()
})
