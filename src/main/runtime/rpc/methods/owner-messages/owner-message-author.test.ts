import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProcessTableRow } from '#shared/process-observation/tables/process-table-snapshot'
import type { RpcContext } from '../../core'
import { authorOf } from './owner-message-author'

const processTable = vi.hoisted(() => {
  const rows: ProcessTableRow[] = []
  return { rows, fails: false, boot: 'boot' }
})

vi.mock('#shared/agent-status/process/agent-process-presence-probe', () => ({
  readAgentProcess: async (pid: number) => ({
    verdict: 'live',
    startTime: `${processTable.boot}:${pid}`,
    zombie: false
  })
}))

vi.mock('#shared/agent-hook-listener/presence/tmux-host-attachment-probe', () => ({
  readSelectedRows: async (pids: readonly number[]) => {
    if (processTable.fails) {
      throw new Error('ps failed')
    }
    return processTable.rows.filter((row) => pids.includes(row.pid))
  }
}))

const LEAF_A = '11111111-1111-4111-8111-111111111111'
const PANE_A = `tab_a:${LEAF_A}`
const PANE_B = 'tab_b:22222222-2222-4222-8222-222222222222'

const row = (
  pid: number,
  ppid: number,
  pgid: number,
  command: string,
  tty = 'ttys001',
  tpgid = 200
): ProcessTableRow => ({ pid, ppid, pgid, tpgid, tty, stat: 'S', command })

// Pane A (ttys001): login 100 > zsh 110 > claude 200 (in front) > bash 210 > orca 220; a watcher 300
// started from the shell before claude; `orca` 400 run by the shell itself, and 410 by a tool 405 whose
// name (`acli`) an agent shares; an editor 700 that left the pane.
// Pane B (ttys002): login 500 > zsh 510 > claude 600 (in front) > orca 620.
const TABLE: ProcessTableRow[] = [
  row(1, 0, 1, '/sbin/launchd', '??', 0),
  row(100, 1, 100, '/usr/bin/login -flp owner /bin/zsh'),
  row(110, 100, 110, '-zsh'),
  row(200, 110, 200, 'claude'),
  row(210, 200, 200, '/bin/bash -c orca note add --title done'),
  row(220, 210, 200, 'node /opt/orca/out/cli/index.js note add --title done'),
  row(300, 110, 300, 'node watcher.js'),
  row(400, 110, 400, 'node /opt/orca/out/cli/index.js note add --title done'),
  row(405, 110, 405, 'acli jira workitem view'),
  row(410, 405, 405, 'node /opt/orca/out/cli/index.js note add --title done'),
  row(700, 1, 700, '/Applications/Editor.app/Contents/MacOS/Editor', '??', 0),
  row(500, 1, 500, '/usr/bin/login -flp owner /bin/zsh', 'ttys002', 600),
  row(510, 500, 510, '-zsh', 'ttys002', 600),
  row(600, 510, 600, 'claude', 'ttys002', 600),
  row(620, 600, 600, 'node /opt/orca/out/cli/index.js note add --title done', 'ttys002', 600)
]

const withRows =
  (pick: (row: ProcessTableRow) => ProcessTableRow | null): (() => ProcessTableRow[]) =>
  () =>
    TABLE.flatMap((r) => pick(r) ?? [])

type Call = {
  pid?: number
  paneKey?: string
  launchToken?: string
  caller?: RpcContext['caller']
  rows?: () => ProcessTableRow[]
  fails?: boolean
  authorityPaneKey?: string
  boot?: string
  paneShowsAgent?: boolean
}

function call(options: Call = {}): Promise<unknown> {
  processTable.rows = options.rows?.() ?? TABLE
  processTable.fails = options.fails ?? false
  processTable.boot = options.boot ?? 'boot'
  const authority = {
    ptyId: 'pty_a',
    processIncarnation: 'pty_a:inc_1',
    paneKey: options.authorityPaneKey ?? PANE_A,
    hostScope: { kind: 'local', hostId: 'local' }
  }
  const runtime = {
    parts: {
      records: {
        getTerminalWorktreeIdForPaneKey: () => 'wt_1',
        getTerminalHandleForPaneKey: () => 'term_a'
      },
      orchestration: {
        verifyOrchestrationCompatibilityCaller: () => null,
        getOrchestrationDispatchAuthority: () => authority,
        orchestrationCallerVerifier: { confirmAgent: () => null }
      },
      agents: { isTerminalRunningAgent: async () => options.paneShowsAgent ?? false },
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
  return authorOf(context, options.pid)
}

const REFUSED = 'Only an agent running in an Orca terminal'

describe.skipIf(process.platform === 'win32')(
  'an agent started by hand in an Orca terminal',
  () => {
    beforeEach(() => {
      processTable.fails = false
    })

    it('is accepted when the calling orca runs under the agent in front of its pane', async () => {
      await expect(call({ pid: 220 })).resolves.toEqual({
        author: {
          worktreeId: 'wt_1',
          paneKey: PANE_A,
          orcaSessionId: null,
          processIncarnation: 'pty_a:inc_1',
          launchTokenHash: null,
          process: { pid: 200, start: 'boot:200', agent: 'claude' },
          askerHost: 'local'
        },
        handTypedAgent: 'claude'
      })
    })

    it('is accepted after its pane moved to another tab', async () => {
      const moved = `tab_moved:${LEAF_A}`
      await expect(call({ pid: 220, authorityPaneKey: moved })).resolves.toMatchObject({
        author: { paneKey: moved }
      })
    })

    it('is accepted when a sandbox moved the calling orca out of the foreground group', async () => {
      const rows = withRows((r) => (r.pid === 220 ? { ...r, pgid: 220, tty: '??', tpgid: 0 } : r))
      await expect(call({ pid: 220, rows })).resolves.toMatchObject({ handTypedAgent: 'claude' })
    })

    it("is accepted under native Claude's versioned binary that leads the pane's input", async () => {
      const rows = withRows((r) =>
        r.pid === 200 ? { ...r, command: '/home/me/.local/share/claude/versions/2.1.354' } : r
      )
      await expect(call({ pid: 220, rows })).resolves.toMatchObject({ handTypedAgent: 'claude' })
    })

    it('is accepted under a tool-named agent when the pane shows an agent', async () => {
      const rows = withRows((r) => (r.tty === 'ttys001' ? { ...r, tpgid: 405 } : r))
      await expect(call({ pid: 410, rows, paneShowsAgent: true })).resolves.toMatchObject({
        handTypedAgent: 'rovo'
      })
    })

    it('names the distinct agent above a tool-named one', async () => {
      const rows = withRows((r) => (r.pid === 210 ? { ...r, command: 'vibe' } : r))
      await expect(call({ pid: 220, rows })).resolves.toMatchObject({ handTypedAgent: 'claude' })
    })

    it.each([
      ['a process started from the pane before the agent', { pid: 300 }],
      ['the shell itself, while the agent is in front', { pid: 400 }],
      [
        'the shell itself, after the agent exited',
        {
          pid: 400,
          rows: withRows((r) =>
            [200, 210, 220].includes(r.pid)
              ? null
              : { ...r, tpgid: r.tty === 'ttys001' ? 400 : r.tpgid }
          )
        }
      ],
      [
        'a tool in front whose name an agent shares',
        {
          pid: 410,
          rows: withRows((r) => (r.tty === 'ttys001' ? { ...r, tpgid: 405 } : r))
        }
      ],
      [
        'an agent stopped in the background of its pane',
        { pid: 220, rows: withRows((r) => (r.tty === 'ttys001' ? { ...r, tpgid: 110 } : r)) }
      ],
      [
        "a versioned binary that does not lead the pane's input",
        {
          pid: 220,
          rows: withRows((r) =>
            r.pid === 200
              ? { ...r, pgid: 110, command: '/home/me/.local/share/claude/versions/2.1.354' }
              : r
          )
        }
      ],
      ['a program that left the pane with its variables', { pid: 700 }],
      ['an agent in another pane naming this one', { pid: 620 }],
      [
        'an agent in another pane naming its own pane on this terminal',
        { pid: 620, paneKey: PANE_B }
      ],
      ['a call that names no process', {}],
      ['a launched agent whose token failed', { pid: 220, launchToken: 'stale' }],
      ['a paired device', { pid: 220, caller: { kind: 'paired-device', deviceId: 'd1' } as const }],
      ['a process table that could not be read', { pid: 220, fails: true }],
      [
        'an agent whose command line is hidden',
        { pid: 220, rows: withRows((r) => (r.pid === 200 ? { ...r, command: '(claude)' } : r)) }
      ],
      [
        'a process table missing the caller',
        { pid: 220, rows: withRows((r) => (r.pid === 220 ? null : r)) }
      ]
    ] satisfies [string, Call][])('is refused for %s', async (_, options) => {
      await expect(call(options)).rejects.toThrow(REFUSED)
    })
  }
)
