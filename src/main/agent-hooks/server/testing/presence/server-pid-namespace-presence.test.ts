import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentHookServer } from '../../agent-hook-server'
import { isSameAgentProcess } from '../../../../../shared/agent-status/process/agent-process-presence'
import {
  primeHostLinuxPidNamespace,
  readHostLinuxPidNamespace
} from '../../../../../shared/agent-status/process/linux-pid-namespace'
import { buildBody, PANE, postHookEvent } from '../server.test-fixtures'

vi.mock('../../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../../telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

async function readOwnLinuxIdentity(): Promise<{
  pid: number
  platform: 'linux'
  startTime: string
}> {
  const stat = await readFile(`/proc/${process.pid}/stat`, 'utf8')
  const fields = stat
    .slice(stat.lastIndexOf(')') + 2)
    .trim()
    .split(/\s+/)
  const boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
  return { pid: process.pid, platform: 'linux', startTime: `${boot}:${fields[19]}` }
}

describe('Linux PID namespace agent presence', () => {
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

  it.skipIf(process.platform !== 'linux')(
    'keeps a foreign-namespace agent alive instead of marking it ended, and still retires it when the shell returns',
    async () => {
      await primeHostLinuxPidNamespace()
      const hostNs = readHostLinuxPidNamespace()
      expect(hostNs).toMatch(/^pid:\[\d+\]$/)
      const foreignNs = hostNs === 'pid:[1]' ? 'pid:[2]' : 'pid:[1]'
      const sandboxedProcess = {
        pid: 2,
        platform: 'linux',
        startTime: '00000000-0000-0000-0000-000000000000:10',
        pidNamespace: foreignNs
      }

      await post(
        { hook_event_name: 'UserPromptSubmit', session_id: 'sandbox-session', prompt: 'run tests' },
        sandboxedProcess
      )

      expect(server.getStatusSnapshotForPane(PANE)).toHaveLength(1)
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
      expect(await server.checkAgentPresence(PANE)).toBeNull()
      expect(await server.agentAcceptsInput(PANE)).toBe(true)

      // Subsequent hooks from the same sandboxed agent continue to update pane state.
      await post(
        { hook_event_name: 'Stop', session_id: 'sandbox-session', last_assistant_message: 'done' },
        sandboxedProcess
      )
      expect(server.getStatusSnapshotForPane(PANE)[0]?.state).toBe('done')
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)

      // When the sandboxed agent exits and the pane shell returns alone, shell-alone proof retires it.
      server.setTerminalPaneLifecycle({
        ownsProcess: () => false,
        isStopping: () => false,
        isReversibleStop: () => false,
        isPlaced: () => true,
        confirmShellAlone: () => Promise.resolve(true)
      })
      server.retireProcessAuthority(PANE, { confirmedExit: true })
      await server.settleExitProofForSleep(PANE)
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'still probes and marks exited when a same-namespace process is gone',
    async () => {
      await primeHostLinuxPidNamespace()
      const hostNs = readHostLinuxPidNamespace()
      expect(hostNs).toMatch(/^pid:\[\d+\]$/)
      const deadHostProcess = {
        pid: 2 ** 22 + 1,
        platform: 'linux',
        startTime: '00000000-0000-0000-0000-000000000000:10',
        pidNamespace: hostNs
      }

      await post(
        { hook_event_name: 'UserPromptSubmit', session_id: 'host-session', prompt: 'run tests' },
        deadHostProcess
      )

      expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)
      expect(await server.checkAgentPresence(PANE)).toBe('exited')
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'keeps accepting the same live owner after a hook refresh adds the host PID namespace',
    async () => {
      await primeHostLinuxPidNamespace()
      const hostNs = readHostLinuxPidNamespace()
      const legacyOwner = await readOwnLinuxIdentity()

      await post(
        {
          hook_event_name: 'UserPromptSubmit',
          session_id: 'upgrade-session',
          prompt: 'before refresh'
        },
        legacyOwner
      )
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)
      expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('before refresh')

      // The managed hook scripts were refreshed while this agent kept running.
      await post(
        {
          hook_event_name: 'UserPromptSubmit',
          session_id: 'upgrade-session',
          prompt: 'after refresh'
        },
        { ...legacyOwner, pidNamespace: hostNs }
      )
      expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('after refresh')
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)

      await post(
        {
          hook_event_name: 'SessionEnd',
          session_id: 'upgrade-session',
          reason: 'prompt_input_exit'
        },
        { ...legacyOwner, pidNamespace: hostNs }
      )
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(true)
    }
  )

  it('treats the same PID and start time in two different known PID namespaces as different processes', () => {
    const base = { pid: 42, platform: 'linux' as const, startTime: 'boot:10' }
    expect(
      isSameAgentProcess(
        { ...base, pidNamespace: 'pid:[4026531836]' },
        { ...base, pidNamespace: 'pid:[4026532999]' }
      )
    ).toBe(false)
    expect(isSameAgentProcess(base, { ...base, pidNamespace: 'pid:[4026531836]' })).toBe(true)
  })

  it.skipIf(process.platform !== 'linux')(
    'refuses a same-provider guest from another PID namespace while a live host process owns the pane',
    async () => {
      await primeHostLinuxPidNamespace()
      const hostNs = readHostLinuxPidNamespace()
      const owner = { ...(await readOwnLinuxIdentity()), pidNamespace: hostNs }
      const foreignNs = hostNs === 'pid:[1]' ? 'pid:[2]' : 'pid:[1]'
      const prompt = () => server.getStatusSnapshotForPane(PANE)[0]?.prompt

      await post(
        {
          hook_event_name: 'UserPromptSubmit',
          session_id: 'owner-session',
          prompt: 'owner prompt'
        },
        owner
      )
      expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)

      await post(
        {
          hook_event_name: 'UserPromptSubmit',
          session_id: 'guest-session',
          prompt: 'guest prompt'
        },
        { pid: 2, platform: 'linux', startTime: 'boot:77', pidNamespace: foreignNs }
      )
      expect(prompt()).toBe('owner prompt')

      await post(
        { hook_event_name: 'SessionEnd', session_id: 'guest-session', reason: 'prompt_input_exit' },
        { pid: 2, platform: 'linux', startTime: 'boot:77', pidNamespace: foreignNs }
      )
      expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)

      // The owner's own later hooks still update the pane.
      await post(
        { hook_event_name: 'UserPromptSubmit', session_id: 'owner-session', prompt: 'owner again' },
        owner
      )
      expect(prompt()).toBe('owner again')
    }
  )

  it.skipIf(process.platform !== 'linux')(
    'lets a sandboxed successor take over from a host owner that exited without SessionEnd',
    async () => {
      await primeHostLinuxPidNamespace()
      const hostNs = readHostLinuxPidNamespace()
      const foreignNs = hostNs === 'pid:[1]' ? 'pid:[2]' : 'pid:[1]'
      const prompt = () => server.getStatusSnapshotForPane(PANE)[0]?.prompt
      const child = spawn('sleep', ['60'], { stdio: 'ignore' })
      try {
        const stat = await readFile(`/proc/${child.pid}/stat`, 'utf8')
        const fields = stat
          .slice(stat.lastIndexOf(')') + 2)
          .trim()
          .split(/\s+/)
        const boot = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
        await post(
          { hook_event_name: 'UserPromptSubmit', session_id: 'host-owner', prompt: 'host prompt' },
          {
            pid: child.pid,
            platform: 'linux',
            startTime: `${boot}:${fields[19]}`,
            pidNamespace: hostNs
          }
        )
        expect(server.hasVerifiableAgentProcess(PANE)).toBe(true)

        // The host agent dies without a SessionEnd hook.
        const exited = new Promise((resolve) => child.once('exit', resolve))
        child.kill('SIGKILL')
        await exited

        await post(
          {
            hook_event_name: 'UserPromptSubmit',
            session_id: 'sandbox-next',
            prompt: 'sandbox prompt'
          },
          { pid: 2, platform: 'linux', startTime: 'boot:77', pidNamespace: foreignNs }
        )
        expect(prompt()).toBe('sandbox prompt')
        expect(server.paneAgentIdentity(PANE)?.ended).toBe(false)
        expect(server.hasVerifiableAgentProcess(PANE)).toBe(false)
      } finally {
        child.kill('SIGKILL')
      }
    }
  )

  it('still restores saved owners and replays the spool after a stop during namespace priming', async () => {
    const queued = join(userDataPath, 'agent-hooks', 'spool', 'pane-queued.jsonl')

    await postHookEvent(
      server,
      buildBody({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'saved-session',
        prompt: 'saved prompt'
      })
    )
    expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('saved prompt')
    server.stop()
    mkdirSync(join(userDataPath, 'agent-hooks', 'spool'), { recursive: true })
    const record = {
      paneKey: 'tab:queued',
      source: 'codex',
      // ast-grep-ignore: test-no-wall-clock -- the spool drops records older than a week by the real clock
      receivedAt: Date.now(),
      payload: { state: 'done' }
    }
    writeFileSync(queued, `${JSON.stringify(record)}\n`)

    // stop() lands while the restarted load still waits for the PID namespace read.
    const interrupted = server.start({ env: 'production', userDataPath })
    server.stop()
    await interrupted

    // The cancelled load must leave the offline spool for the next start.
    expect(statSync(queued).size).toBeGreaterThan(0)

    await server.start({ env: 'production', userDataPath })
    expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('saved prompt')
    expect(statSync(queued).size).toBe(0)
  })

  it('restores saved owners when the next start follows the interrupted stop right away', async () => {
    const queued = join(userDataPath, 'agent-hooks', 'spool', 'pane-queued.jsonl')

    await postHookEvent(
      server,
      buildBody({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'saved-session',
        prompt: 'saved prompt'
      })
    )
    expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('saved prompt')
    server.stop()
    mkdirSync(join(userDataPath, 'agent-hooks', 'spool'), { recursive: true })
    const record = {
      paneKey: 'tab:queued',
      source: 'codex',
      // ast-grep-ignore: test-no-wall-clock -- the spool drops records older than a week by the real clock
      receivedAt: Date.now(),
      payload: { state: 'done' }
    }
    writeFileSync(queued, `${JSON.stringify(record)}\n`)

    // stop() lands while the restarted load still waits for the PID namespace read.
    const interrupted = server.start({ env: 'production', userDataPath })
    server.stop()
    const restarted = server.start({ env: 'production', userDataPath })
    await interrupted
    await restarted

    expect(server.getStatusSnapshotForPane(PANE)[0]?.prompt).toBe('saved prompt')
    expect(statSync(queued).size).toBe(0)
  })
})
