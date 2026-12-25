import { expect, it, vi } from 'vitest'
import { createWindowsHookRootEvidenceReader } from './windows-hook-root-evidence'
import { previewHookPresence } from '../../../shared/agent-hook-listener/presence/agent-hook-presence-transition'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'

const consolePids = vi.hoisted(() => ({ current: new Set([100, 200, 300]) }))

vi.mock('../../windows/windows-process-table', () => ({
  readWindowsProcessIdentityTable: async () => [
    // Git Bash: launcher, its real bash, the exec'd interactive bash, and the fork that started the agent.
    { pid: 500, ppid: 1, name: 'bash.exe', creationTimeMs: 5000 },
    { pid: 510, ppid: 500, name: 'bash.exe', creationTimeMs: 5100 },
    { pid: 520, ppid: 510, name: 'bash.exe', creationTimeMs: 5200 },
    { pid: 530, ppid: 520, name: 'bash.exe', creationTimeMs: 5300 },
    { pid: 540, ppid: 530, name: 'claude.exe', creationTimeMs: 5400 },
    { pid: 550, ppid: 540, name: 'claude.exe', creationTimeMs: 5500 },
    { pid: 560, ppid: 540, name: 'bash.exe', creationTimeMs: 5600 },
    { pid: 570, ppid: 560, name: 'claude.exe', creationTimeMs: 5700 },
    { pid: 580, ppid: 520, name: 'codex.exe', creationTimeMs: 5800 },
    { pid: 591, ppid: 590, name: 'claude.exe', creationTimeMs: 5910 },
    { pid: 100, ppid: 1, name: 'pwsh.exe', creationTimeMs: 1000 },
    { pid: 200, ppid: 100, name: 'claude.exe', creationTimeMs: 2000 },
    { pid: 300, ppid: 200, name: 'claude.exe', creationTimeMs: 3000 },
    { pid: 400, ppid: 100, name: 'claude.exe', creationTimeMs: 4000 }
  ],
  readWindowsProcessIdentityTableFresh: async () => []
}))
vi.mock('../../providers/foreground/windows/console-attached-processes', () => ({
  readWindowsConsoleAttachedProcessIds: async () => consolePids.current
}))

it('binds an empty Windows owner slot to the pane child, never its nested agent or a reused PID', async () => {
  const read = createWindowsHookRootEvidenceReader(async () => ({ pid: 100, incarnation: 'pty-a' }))
  const hook = (pid: number, startTime: string, ended = false): AgentHookEventPayload => ({
    paneKey: 'pane-a',
    connectionId: null,
    payload: { agentType: 'claude', state: 'working', prompt: '' },
    providerSession: { key: 'session_id', id: 'same-session' },
    agentPresence: {
      agent: 'claude',
      process: { pid, platform: 'win32', startTime },
      ...(ended ? { ended: true } : {})
    }
  })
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
  const detached = hook(400, '4000')
  const detachedProof = await evidence(detached)
  expect(detachedProof?.verdict).toBe('unattached')
  const unowned = previewHookPresence(
    detached,
    undefined,
    true,
    false,
    detachedProof?.verdict
  ).transitioned
  expect(unowned?.agentPresence?.process).toBeUndefined()
  const proof = await evidence(parent)
  expect(proof).toEqual({ verdict: 'root', binding: 'pty-a' })
  const owner = previewHookPresence(parent, unowned, true, false, proof?.verdict).transitioned!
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

it('binds an agent its pane reaches only through shells, and says when it could not tell', async () => {
  // Each case is its own pane: a reader remembers which processes share a pane's console.
  const evidence = (pid: number, startTime: string) =>
    createWindowsHookRootEvidenceReader(async () => ({ pid: 500, incarnation: 'pty-b' }))({
      paneKey: 'pane-b',
      worktreeId: undefined,
      agent: 'claude',
      process: { pid, platform: 'win32', startTime }
    })
  const shells = [500, 510, 520, 530]

  consolePids.current = new Set([...shells, 540, 550])
  expect(await evidence(540, '5400')).toEqual({ verdict: 'root', binding: 'pty-b' })
  // A nested agent stays its parent agent's, however many shells sit between them.
  consolePids.current = new Set([...shells, 540, 560, 570])
  expect(await evidence(570, '5700')).toEqual({ verdict: 'unattached' })
  // Another agent on the console may be the one in front.
  consolePids.current = new Set([...shells, 540, 580])
  expect(await evidence(540, '5400')).toEqual({ verdict: 'unattached' })

  // Git Bash exits the process a script ran from, which leaves only the console to go by.
  consolePids.current = new Set([...shells, 591])
  expect(await evidence(591, '5910')).toEqual({ verdict: 'unattached', unavailable: true })
  consolePids.current = new Set(shells)
  expect(await evidence(591, '5910')).toEqual({ verdict: 'unattached' })
})
