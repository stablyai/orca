import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { resolveOpenTabOccupantAgent } from '@/lib/agent-session/tab-identity/open-tab-occupant-agent'
import { toAppSshPtyId } from '../../../../../../shared/remote-runtime/ssh/ssh-pty-id'
import type { TerminalSideEffectFact } from '../../../../../../shared/terminal/output/terminal-side-effect-facts'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { dispatchTerminalSideEffectBatch } from '../../pty-transport/output/terminal-side-effect-facts-handler'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { bindPaneSideEffectFacts } from '../output/pane-side-effect-facts'
import { installSleepingRecordAccess } from '../startup/sleeping-record-access'
import { installCommandInferredPaneAgent } from './command-inferred-pane-agent'
import { installPaneAgentIdentity } from './pane-agent-identity'
import { installShellCommandInference } from './shell-command-inference'

// Regression: marks and typed lines arrive in any order, and a wrong pairing hides a running agent.
// bash keeps the title `user@host: ~`, and the host names the foreground program without arguments.
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const PANE_KEY = makePaneKey('tab-1', LEAF_ID)
const LAYOUT: TerminalLayoutSnapshot = {
  root: { type: 'leaf', leafId: LEAF_ID },
  activeLeafId: LEAF_ID,
  expandedLeafId: null
}
let foreground: string | null
let hostAnswers: boolean
let epoch: number
let incarnation: string

function openPane(local = false): ConnectPanePtySession {
  const ptyId = local ? 'pty-1' : toAppSshPtyId('host', 'relay-1')
  const partial = {
    cacheKey: PANE_KEY,
    disposed: false,
    mainSideEffectAuthority: local,
    executionHostId: local ? 'local' : 'ssh:host',
    worktreeConnectionId: local ? null : 'host',
    remotePtyIncarnationId: local ? null : 'inc-1',
    deps: {
      worktreeId: 'wt1',
      tabId: 'tab-1',
      cwd: '/home/u',
      isVisibleRef: { current: true },
      onAgentExitedRef: { current: vi.fn() }
    },
    pane: {
      id: 1,
      leafId: LEAF_ID,
      terminal: { parser: { registerOscHandler: () => ({ dispose: () => {} }) } }
    },
    transport: {
      getPtyId: () => ptyId,
      getConnectionId: () => (local ? null : 'host'),
      getLocalSessionMetadata: () =>
        local ? { cwd: 'C:\\repo', shellOverride: 'powershell.exe' } : null
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies every field the installers read.
  const session = partial as unknown as ConnectPanePtySession
  installSleepingRecordAccess(session)
  installCommandInferredPaneAgent(session)
  installPaneAgentIdentity(session)
  installShellCommandInference(session)
  session.clearStaleAgentTabTitleOnConfirmedShell = vi.fn()
  session.writeInputModeGround = vi.fn()
  session.flushPendingInterruptInference = vi.fn()
  session.dropCommandFinishedStatusIfSameTurn = vi.fn()
  bindPaneSideEffectFacts(session)
  session.registerSideEffectFactConsumerForPty(ptyId)
  return session
}

/** The shell's command mark, on the path that reports it for this pane. */
function mark(session: ConnectPanePtySession, kind: 'command-started' | 'command-finished'): void {
  if (!session.mainSideEffectAuthority) {
    const started = kind === 'command-started'
    session.commandLifecycle.handlePtyData(started ? '\x1b]133;C\x07' : '\x1b]133;D;0\x07')
    return
  }
  const fact: TerminalSideEffectFact = kind === 'command-started' ? { kind } : { kind, exitCode: 0 }
  dispatchTerminalSideEffectBatch({ ptyId: 'pty-1', seq: 1, facts: [fact] })
}

async function run(session: ConnectPanePtySession, line: string, program: string): Promise<void> {
  session.observeAcceptedShellCommandInput(`${line}\r`)
  foreground = program
  mark(session, 'command-started')
  await vi.advanceTimersByTimeAsync(400)
}

async function finish(session: ConnectPanePtySession, waitMs = 10_000): Promise<void> {
  foreground = null
  mark(session, 'command-finished')
  await vi.advanceTimersByTimeAsync(waitMs)
}

function tabLogo(): string | null {
  const state = useAppStore.getState()
  return resolveOpenTabOccupantAgent({
    tabId: 'tab-1',
    title: 'user@host: ~',
    layout: LAYOUT,
    agentStatusByPaneKey: state.agentStatusByPaneKey,
    sleepingAgentSessionsByPaneKey: {},
    paneForegroundAgentByPaneKey: state.paneForegroundAgentByPaneKey
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  useAppStore.setState(useAppStore.getInitialState(), true)
  foreground = null
  hostAnswers = true
  epoch = 0
  incarnation = 'inc-1'
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' })
  vi.stubGlobal('window', {
    api: {
      pty: {
        getForegroundProcess: async () => foreground ?? 'bash',
        confirmForegroundProcess: async () => foreground ?? 'bash',
        inspectProcess: async () => {
          if (!hostAnswers) {
            await new Promise(() => {})
          }
          return {
            foregroundProcess: foreground ?? 'bash',
            hasChildProcesses: foreground !== null,
            foregroundProcessEvidence: {
              verdict: 'live',
              processName: foreground,
              authorityGeneration: 'gen-1',
              observationEpoch: ++epoch,
              capturedAgeMs: 0,
              ptyId: 'relay-1',
              ptyIncarnationId: incarnation,
              fence: {
                platform: 'posix',
                shellPid: 10,
                shellStartTime: 't',
                tty: 'pts/1',
                foregroundPgid: 11
              }
            }
          }
        }
      }
    }
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe.each([
  ['remote', false],
  ['local', true]
])('%s bash pane', (_where, local) => {
  it('gives a management command no logo and the agent typed after it its logo', async () => {
    const session = openPane(local)
    await run(session, 'openclaw logs --follow', 'openclaw')
    expect(tabLogo()).toBeNull()
    // Status, key handling and notifications still read the program itself.
    expect(useAppStore.getState().paneForegroundAgentByPaneKey[PANE_KEY]).toMatchObject({
      agent: 'openclaw',
      agentEvidence: 'process-read'
    })
    await finish(session)
    await run(session, 'openclaw', 'openclaw')
    expect(tabLogo()).toBe('openclaw')
  })

  it.each([
    ['a listed command and the agent', 'codex login', 'codex'],
    ['an alias of the agent and a listed command', 'cx', 'codex login']
  ])('gives the agent its logo when one paste holds %s', async (_lines, first, second) => {
    // bash and zsh report a single start for the whole paste.
    const session = openPane(local)
    session.observeAcceptedShellCommandInput(`\x1b[200~${first}\r${second}\x1b[201~`)
    await run(session, '', 'codex')
    expect(tabLogo()).toBe('codex')
  })
})

it('shows the logo of an agent that starts in a hidden pane, where no start mark arrives', async () => {
  const session = openPane()
  await run(session, 'openclaw logs', 'openclaw')
  await finish(session)
  foreground = 'openclaw'
  session.sampleVisiblePaneForegroundAgent(true)
  await vi.advanceTimersByTimeAsync(400)
  expect(tabLogo()).toBe('openclaw')
})

it('does not hand a typed command to a restarted terminal', async () => {
  const session = openPane()
  session.observeAcceptedShellCommandInput('openclaw logs\r')
  incarnation = 'inc-2'
  session.remotePtyIncarnationId = incarnation
  foreground = 'openclaw'
  mark(session, 'command-started')
  session.sampleVisiblePaneForegroundAgent(true)
  await vi.advanceTimersByTimeAsync(400)
  expect(tabLogo()).toBe('openclaw')
})

it('drops an old mark when the next command starts, before a host read that never returns', async () => {
  const session = openPane()
  await run(session, 'openclaw logs', 'openclaw')
  await finish(session, 20)
  hostAnswers = false
  await run(session, 'openclaw', 'openclaw')
  expect(tabLogo()).toBe('openclaw')
})

it('forgets a command typed in a nested shell that reported no start', async () => {
  const session = openPane()
  await run(session, 'ssh box', 'ssh')
  session.observeAcceptedShellCommandInput('openclaw logs\r')
  foreground = 'openclaw'
  // The end of `ssh` and the start of the agent can arrive in one chunk.
  session.commandLifecycle.handlePtyData('\x1b]133;D;0\x07\x1b]133;C\x07')
  await vi.advanceTimersByTimeAsync(400)
  expect(tabLogo()).toBe('openclaw')
})
