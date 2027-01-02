import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createRuntime,
  LAUNCH_TOKEN,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  WORKTREE_ID
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import type { DaemonLaunchNote } from '../../../daemon/protocol/daemon-launch-note-protocol'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground-verdict'

type Runtime = Awaited<ReturnType<typeof createRuntime>>['runtime']

const NOTE = { launchToken: LAUNCH_TOKEN, launchConfig: { agentArgs: '', agentEnv: {} } }

/** The daemon names the agent it started for life, whatever runs there now. */
function reattach(runtime: Runtime, launchNote: DaemonLaunchNote | null): void {
  const incarnationId = 'after-restart'
  runtime.parts.registry.registerPty(PTY_ID, WORKTREE_ID, null, {
    tabId: TAB_ID,
    leafId: LEAF_ID,
    incarnationId,
    providerReattachLaunchIdentity: { incarnationId, launchAgent: 'claude' },
    reattach: { launchNote }
  })
}

function relaunch(runtime: Runtime) {
  const launch = { launchToken: 'next-launch', launchAgent: 'claude' as const }
  const pty = runtime.parts.records.ptysById.get(PTY_ID)!
  runtime.parts.records.terminalIdentity.setPtyLaunchIdentity(pty, null, null)
  runtime.parts.registry.registerPty(PTY_ID, WORKTREE_ID, null, {
    tabId: TAB_ID,
    leafId: LEAF_ID,
    incarnationId: 'relaunched',
    agentLaunchAuthority: { ...launch, launchConfig: NOTE.launchConfig }
  })
  return { pty, launch }
}

describe.each<[string, (runtime: Runtime) => void]>([
  ['a reattach whose launch note was retired', (runtime) => reattach(runtime, null)],
  ['a reattach whose launch note is live', (runtime) => reattach(runtime, NOTE)],
  ['an exit hook', (runtime) => runtime.parts.workers.observeWorkerAgentExit(PANE_KEY)]
])('the launched agent’s name after %s', (_name, observe) => {
  let runtime: Runtime
  let answer: (foreground: LaunchedAgentForeground) => Promise<void>

  beforeEach(async () => {
    ;({ runtime } = await createRuntime(null, { launchAgent: 'claude' }))
    const { promise, resolve } = Promise.withResolvers<LaunchedAgentForeground>()
    vi.spyOn(runtime.parts.agents, 'readLaunchedAgentForeground').mockReturnValue(promise)
    answer = async (foreground) => {
      resolve(foreground)
      await new Promise((settled) => setImmediate(settled))
    }
  })

  afterEach(() => vi.restoreAllMocks())

  it.each([
    ['shell', null],
    ['agent', 'claude'],
    ['unknown', 'claude']
  ] as const)('with the %s in front is %s', async (foreground, name) => {
    observe(runtime)
    await answer(foreground)
    expect(runtime.parts.agents.getPaneTerminalAgent(PTY_ID)).toBe(name)
  })

  it('goes with the shell in front even when a prompt send had seen the agent there', async () => {
    observe(runtime)
    runtime.parts.records.ptysById.get(PTY_ID)!.foregroundAgent = 'claude'
    await answer('shell')
    expect(runtime.parts.agents.getPaneTerminalAgent(PTY_ID)).toBeNull()
  })

  it('stays when a new launch starts while the shell is being read', async () => {
    observe(runtime)
    const { pty, launch } = relaunch(runtime)
    await answer('shell')
    expect(pty).toMatchObject(launch)
  })
})

it('an earlier agent’s exit leaves a launch whose shell is still starting', async () => {
  const { runtime } = await createRuntime(null, { launchAgent: 'claude' })
  const { pty, launch } = relaunch(runtime)
  vi.spyOn(runtime.parts.agents, 'readLaunchedAgentForeground').mockResolvedValue('shell')
  runtime.parts.workers.observeWorkerAgentExit(PANE_KEY)
  await new Promise((settled) => setImmediate(settled))
  expect(pty).toMatchObject(launch)
})
