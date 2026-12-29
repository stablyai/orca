import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import type { AgentProcessObservation } from '#shared/agent-status/process/agent-process-presence-probe'
import type { RpcContext } from '../../core'
import { authorOf } from './owner-message-author'

const LEAF_A = '11111111-1111-4111-8111-111111111111'
const PANE_A = `tab_a:${LEAF_A}`
const PANE_B = 'tab_b:22222222-2222-4222-8222-222222222222'

const row = (pid: number, ppid: number, pgid: number, command: string): ProcessTableRow => ({
  pid,
  ppid,
  pgid,
  tpgid: 0,
  stat: 'S',
  command
})
const root = (pid: number, foreground: number): ProcessTableRow => ({
  ...row(pid, 1, pid, '/usr/bin/login -flp owner /bin/zsh'),
  tpgid: foreground
})

// Pane A: login 100 > zsh 110 > claude 200 (in front) > bash 210 > orca 220; a watcher 300 started
// from the shell before claude; `orca` 400 run by the shell itself, and 410 by a tool 405 whose name
// (`acli`) an agent shares; an editor 700 that left the pane.
// Pane B: login 500 > zsh 510 > claude 600 (in front) > orca 620.
const TABLE: ProcessTableRow[] = [
  root(100, 200),
  row(110, 100, 110, '-zsh'),
  row(200, 110, 200, 'claude'),
  row(210, 200, 210, '/bin/bash -c orca note add --title done'),
  row(220, 210, 210, 'node /opt/orca/out/cli/index.js note add --title done'),
  row(300, 110, 300, 'node watcher.js'),
  row(400, 110, 400, 'node /opt/orca/out/cli/index.js note add --title done'),
  row(405, 110, 405, 'acli jira workitem view'),
  row(410, 405, 405, 'node /opt/orca/out/cli/index.js note add --title done'),
  row(700, 1, 700, '/Applications/Editor.app/Contents/MacOS/Editor'),
  root(500, 600),
  row(510, 500, 510, '-zsh'),
  row(600, 510, 600, 'claude'),
  row(620, 600, 600, 'node /opt/orca/out/cli/index.js note add --title done')
]

type Call = {
  pid?: number
  paneKey?: string
  launchToken?: string
  caller?: RpcContext['caller']
  table?: () => Promise<readonly ProcessTableRow[]>
  authorityPaneKey?: string
  /** The launch main holds again for pane A's process after a restart. */
  heldLaunchToken?: string
  /** Each process's read; by default every one runs, started at a time of its own. */
  readProcess?: (pid: number) => Promise<AgentProcessObservation>
}

const started = (startTime: string): AgentProcessObservation => ({
  verdict: 'live',
  startTime,
  zombie: false
})

// A call naming pane A's terminal, as every process that inherited its variables can.
function call(options: Call = {}): Promise<unknown> {
  const authority = {
    ptyId: 'pty_a',
    processIncarnation: 'pty_a:inc_1',
    paneKey: options.authorityPaneKey ?? PANE_A,
    hostScope: { kind: 'local', hostId: 'local' }
  }
  const held = options.heldLaunchToken && sha256(options.heldLaunchToken)
  const runtime = {
    parts: {
      records: {
        getTerminalWorktreeIdForPaneKey: () => 'wt_1',
        getTerminalHandleForPaneKey: () => 'term_a'
      },
      orchestration: {
        verifyOrchestrationCompatibilityCaller: () => null,
        getOrchestrationDispatchAuthority: () => authority,
        orchestrationCallerVerifier: {
          confirmAgent: (_pane: string, identity: { launchTokenHash: string }) =>
            held && identity.launchTokenHash === held ? 'term_a' : null
        }
      },
      ptyHost: {
        ptyController: {
          listProcesses: async () => [{ id: 'pty_a', rootProcessId: 100, cwd: '', title: '' }]
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields authorOf reads.
  const context = {
    caller: options.caller ?? { kind: 'local-cli' },
    orchestrationCaller: undefined,
    orchestrationCompatibilityEvidence: {
      terminalHandle: 'term_a',
      paneKey: options.paneKey ?? PANE_A,
      ...(options.launchToken ? { launchToken: options.launchToken } : {})
    },
    runtime
  } as unknown as RpcContext
  return authorOf(
    context,
    options.pid,
    options.table ?? (async () => TABLE),
    options.readProcess ?? (async (pid) => started(`boot:${pid}`))
  )
}

const REFUSED = 'Only an agent running in an Orca terminal'
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

describe.skipIf(process.platform === 'win32')(
  'an agent started by hand in an Orca terminal',
  () => {
    it('is accepted when the calling orca runs under the agent in front of its pane', async () => {
      await expect(call({ pid: 220 })).resolves.toEqual({
        worktreeId: 'wt_1',
        paneKey: PANE_A,
        orcaSessionId: null,
        processIncarnation: 'pty_a:inc_1',
        launchTokenHash: expect.stringMatching(/^agent-process:[0-9a-f]{64}$/),
        askerHost: 'local'
      })
    })

    it('is accepted when its launch survived an Orca restart that left its token unprovable', async () => {
      await expect(call({ pid: 220, launchToken: 'stale' })).resolves.toMatchObject({
        paneKey: PANE_A,
        launchTokenHash: expect.stringMatching(/^agent-process:/)
      })
    })

    it('stays known by its launch after a restart while main holds that launch again', async () => {
      // The hash it asked under, so it still lists, changes and reads what it asked before.
      await expect(
        call({ pid: 220, launchToken: 'launch_a', heldLaunchToken: 'launch_a' })
      ).resolves.toMatchObject({
        processIncarnation: 'pty_a:inc_1',
        launchTokenHash: sha256('launch_a')
      })
      await expect(
        call({ pid: 220, launchToken: 'launch_a', heldLaunchToken: 'launch_b' })
      ).resolves.toMatchObject({ launchTokenHash: expect.stringMatching(/^agent-process:/) })
    })

    it('is known by its agent process, not by the terminal that outlives it', async () => {
      const first = await call({ pid: 220 })
      const next = TABLE.map((r) => (r.pid === 200 ? { ...r, pid: 230 } : r)).map((r) =>
        r.ppid === 200 ? { ...r, ppid: 230 } : r
      )
      await expect(call({ pid: 220, table: async () => next })).resolves.not.toEqual(first)
      // A later agent of the same kind given the same process id in this terminal is another one too.
      await expect(
        call({ pid: 220, readProcess: async (pid) => started(`boot:${pid}:later`) })
      ).resolves.not.toEqual(first)
    })

    it('is accepted after its pane moved to another tab', async () => {
      const moved = `tab_moved:${LEAF_A}`
      await expect(call({ pid: 220, authorityPaneKey: moved })).resolves.toMatchObject({
        paneKey: moved
      })
    })

    it.each([
      ['a process started from the pane before the agent', { pid: 300 }],
      ['the shell itself, after the agent exited', { pid: 400 }],
      [
        'a tool in front whose name an agent shares',
        { pid: 410, table: async () => TABLE.map((r) => (r.pid === 100 ? root(100, 405) : r)) }
      ],
      ['a program that left the pane with its variables', { pid: 700 }],
      ['an agent in another pane naming this one', { pid: 620 }],
      [
        'an agent in another pane naming its own pane on this terminal',
        { pid: 620, paneKey: PANE_B }
      ],
      ['a call that names no process', {}],
      ['a paired device', { pid: 220, caller: { kind: 'paired-device', deviceId: 'd1' } as const }],
      [
        'a process table that could not be read',
        { pid: 220, table: () => Promise.reject(new Error('ps failed')) }
      ],
      [
        'an agent whose command line is hidden',
        {
          pid: 220,
          table: async () => TABLE.map((r) => (r.pid === 200 ? { ...r, command: '(claude)' } : r))
        }
      ],
      [
        'an agent whose start cannot be read',
        { pid: 220, readProcess: async () => ({ verdict: 'unverifiable' as const }) }
      ],
      [
        'a process table missing the caller',
        { pid: 220, table: async () => TABLE.filter((r) => r.pid !== 220) }
      ]
    ] satisfies [string, Call][])('is refused for %s', async (_, options) => {
      await expect(call(options)).rejects.toThrow(REFUSED)
    })
  }
)
