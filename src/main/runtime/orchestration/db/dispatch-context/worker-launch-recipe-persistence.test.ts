import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { HeadlessEmulator } from '../../../../daemon/emulation/headless-emulator'
import { SessionShellReadyBarrier } from '../../../../daemon/sessions/session-shell-ready-barrier'
import { captureWorkerResumeSession } from '../../../rpc/methods/orchestration/worker/follow-up/worker-resume-session-capture'
import { seedReadyWorker } from '../../../terminal/lifecycle/worker-in-place-replacement.test-fixture'
import {
  createRuntime,
  LAUNCH_TOKEN,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  WORKTREE_ID
} from '../../mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { OrchestrationDb } from '../orchestration-db'
import { readWorkerResumeSession } from './worker-follow-up-lineage'

const READY = '\x1b]777;orca-shell-ready\x07'
const START = '\x1b]133;C\x07'
const finish = (exitCode: number) => `\x1b]133;D;${exitCode}\x07`

let dispose = (): void => {}
afterEach(() => dispose())

async function launchedWorker(agent: 'antigravity' | 'grok', agentArgs: string) {
  const database = new OrchestrationDb(':memory:')
  const statuses: AgentStatusIpcPayload[] = []
  const { runtime } = await createRuntime(database, {
    launchAgent: null,
    getPublicAgentStatusSnapshotForPane: () => statuses
  })
  runtime.parts.registry.registerPty(PTY_ID, WORKTREE_ID, null, {
    tabId: TAB_ID,
    leafId: LEAF_ID,
    incarnationId: 'mailbox-incarnation',
    agentLaunchAuthority: {
      launchToken: LAUNCH_TOKEN,
      launchAgent: agent,
      launchConfig: { agentArgs, agentEnv: {} }
    }
  })
  const dispatchId = seedReadyWorker(database)
  database.db.prepare('UPDATE worker_terminal_resources SET resume_session = NULL').run()

  const emulator = new HeadlessEmulator({ cols: 80, rows: 24 })
  const shell = new SessionShellReadyBarrier({
    sessionId: PTY_ID,
    subprocess: {
      pid: 1,
      shellPath: '/bin/bash',
      getForegroundProcess: () => 'bash',
      write: () => {},
      resize: () => {},
      kill: () => {},
      forceKill: () => {},
      terminateOwnedTree: () => 'unavailable',
      signal: () => {},
      onData: () => {},
      onExit: () => {},
      dispose: () => {}
    },
    responderParser: emulator.responderParser,
    shellReadySupported: true,
    shellReadyTimeoutMs: undefined,
    installDeviceAttributesFilter: () => {},
    releaseDeviceAttributesFilter: () => {},
    acceptStartupIngress: (data) => runtime.parts.ingestion.onPtyData(PTY_ID, data, 1)
  })
  dispose = () => {
    shell.dispose()
    emulator.dispose()
    database.close()
  }
  shell.tryEnqueue(`${agent} ${agentArgs}\r`)
  return {
    /** Terminal output, and the foreground reads its marks ask for. */
    async print(...chunks: string[]) {
      for (const chunk of chunks) {
        shell.ingestSubprocessData(chunk)
        await new Promise((read) => setImmediate(read))
      }
    },
    /** The arguments a reopen replays once the agent in the terminal reports `conversation`. */
    replayedArgs(conversation: string) {
      statuses.splice(0, statuses.length, {
        paneKey: PANE_KEY,
        connectionId: null,
        launchToken: LAUNCH_TOKEN,
        agentType: agent,
        providerSession: {
          key: agent === 'grok' ? 'session_id' : 'conversation_id',
          id: conversation
        },
        state: 'done',
        prompt: '',
        receivedAt: 1,
        stateStartedAt: 1
      })
      const worker = database.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!
      captureWorkerResumeSession(runtime.parts.workers, database, worker, 0)
      const saved = readWorkerResumeSession(
        database.workerTerminals.getWorkerTerminalResource(worker.id)
      )
      expect(saved?.providerSession.id).toBe(conversation)
      return saved?.launchConfig?.agentArgs
    }
  }
}

describe.each([
  ['antigravity', '--dangerously-skip-permissions'],
  ['grok', '--permission-mode bypassPermissions']
] as const)('the %s launch arguments a reopened worker replays', (agent, args) => {
  it('survive finish marks the shell prints before running the launch', async () => {
    const worker = await launchedWorker(agent, args)
    // The prompt reports a finish from its hook, split across reads, then from its own text.
    await worker.print('\x1b]133;D', ';0\x07\x1b]133;A\x07', READY, `${finish(0)}$ `)
    await worker.print(`${agent}\r\n${START}`, 'agent screen')
    expect(worker.replayedArgs('launched')).toBe(args)
  })

  it('are not given to an agent typed after a launch that ended with no conversation', async () => {
    const worker = await launchedWorker(agent, args)
    await worker.print(READY, `$ ${agent}\r\n${START}`, 'agent screen', `${finish(130)}$ `)
    await worker.print(`${agent}\r\n${START}`, 'agent screen')
    expect(worker.replayedArgs('typed')).toBeUndefined()
  })
})
