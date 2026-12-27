import { mkdtempSync, rmSync } from 'node:fs'
import { readFile, readlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const SANDBOXED = { pid: 2, platform: 'linux', startTime: 'boot:10' }
const SANDBOX_NAMESPACE = { pidNamespace: 'pid:[1]' }

async function readOwnProcess() {
  const stat = await readFile('/proc/self/stat', 'utf8')
  const startTicks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
  const boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
  return { pid: process.pid, platform: 'linux', startTime: `${boot}:${startTicks}` }
}

describe.skipIf(process.platform !== 'linux')('agents in another Linux PID namespace', () => {
  let server: AgentHookServer
  let userDataPath: string

  beforeEach(async () => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-pid-ns-'))
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
  })

  afterEach(() => {
    server.stop()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const post = (payload: Record<string, unknown>, agentProcess: Record<string, unknown>) =>
    postHookEvent(server, buildBody(payload, { agentProcess: JSON.stringify(agentProcess) }))
  const prompt = (session: string, text: string, agentProcess: Record<string, unknown>) =>
    post({ hook_event_name: 'UserPromptSubmit', session_id: session, prompt: text }, agentProcess)
  const resume = (session: string, agentProcess: Record<string, unknown>) =>
    post({ hook_event_name: 'SessionStart', session_id: session, source: 'resume' }, agentProcess)
  const end = (session: string, reason: string, agentProcess: Record<string, unknown>) =>
    post({ hook_event_name: 'SessionEnd', session_id: session, reason }, agentProcess)
  const shownPrompt = () => server.getStatusSnapshotForPane(PANE)[0]?.prompt

  it('revives a sandboxed agent an older build saved as ended', async () => {
    await prompt('sandbox', 'before upgrade', SANDBOXED)
    expect(await server.checkAgentPresence(PANE)).toBe('exited')
    server.stop()
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)

    await prompt('sandbox', 'after upgrade', { ...SANDBOXED, ...SANDBOX_NAMESPACE })

    expect(shownPrompt()).toBe('after upgrade')
    expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
    expect(await server.checkAgentPresence(PANE)).toBeNull()
    expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)
  })

  it('ends a sandboxed agent on its own quit, not on a nested run finishing or a late hook', async () => {
    const sandboxed = { ...SANDBOXED, ...SANDBOX_NAMESPACE }
    const nested = { ...sandboxed, pid: 9 }
    const ended = () => server.paneAgentIdentity(PANE)?.ended
    await prompt('owner', 'run a nested claude -p', sandboxed)
    for (const reason of ['other', 'prompt_input_exit']) {
      await resume('nested', nested)
      await prompt('nested', 'nested', nested)
      await end('nested', reason, nested)
      expect(ended()).toBe(false)
    }

    await end('owner', 'resume', sandboxed)
    await resume('switched', sandboxed)
    expect(ended()).toBe(false)
    await end('switched', 'prompt_input_exit', sandboxed)
    expect(ended()).toBe(true)
    await post({ hook_event_name: 'Stop', session_id: 'switched' }, sandboxed)
    expect(ended()).toBe(true)

    await resume('switched', sandboxed)
    expect(ended()).toBe(false)
  })

  it('keeps a saved host agent as owner once its hooks report their PID namespace', async () => {
    const owner = await readOwnProcess()
    await prompt('owner', 'before upgrade', owner)
    server.stop()
    server = new AgentHookServer()
    await server.start({ env: 'production', userDataPath })

    await prompt('owner', 'after upgrade', {
      ...owner,
      pidNamespace: await readlink('/proc/self/ns/pid')
    })
    expect(shownPrompt()).toBe('after upgrade')
    expect(await server.checkAgentPresence(PANE)).toBe('live')

    await prompt('guest', 'from a nested sandbox', { ...SANDBOXED, ...SANDBOX_NAMESPACE })
    expect(shownPrompt()).toBe('after upgrade')
  })
})
