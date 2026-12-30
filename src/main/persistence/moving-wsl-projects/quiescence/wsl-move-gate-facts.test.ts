import { expect, it } from 'vitest'
import { collectWslMoveGateInputs, type WslMoveDispatchRow } from './wsl-move-gate-facts'
import {
  classifyWslGuestPaneForeground,
  parseWslGuestPaneProcesses,
  type WslGuestPaneForeground
} from './wsl-move-guest-foreground'
import { assessWslMoveTerminals, type WslMoveChatFacts } from './wsl-move-terminal-gate'

type ChatAgent = WslMoveDispatchRow['chatAgent']

async function blockers(
  state: string,
  chatAgent: ChatAgent,
  chats: readonly WslMoveChatFacts[] = []
): Promise<string[]> {
  const gate = assessWslMoveTerminals(
    await collectWslMoveGateInputs(
      {
        listTerminals: () => [],
        liveSessions: async () => [],
        inspect: async () => {
          throw new Error('no terminal to inspect')
        },
        agentRows: () => [],
        scrollbackBytes: async () => 0,
        chats: async () => chats,
        automationRuns: () => [],
        dispatches: async () => [{ dispatchId: 'd1', worktreeId: 'wt-moving', state, chatAgent }]
      },
      { workspaceIds: ['wt-moving'], workspaceKeys: new Set(['wt-moving']) }
    )
  )
  return gate.verdict === 'blocked' ? gate.blockers.map(({ kind }) => kind) : []
}

it.each<[string, ChatAgent, string[]]>([
  ['starting', 'stopped', ['dispatch-running']],
  ['ready', 'running', ['dispatch-running']],
  ['ready', 'stopped', []],
  ['start_unknown', 'running', []],
  ['stopping', 'running', []],
  ['stop_unknown', 'running', []],
  ['ready', null, ['dispatch-running']],
  ['start_unknown', null, ['dispatch-running']],
  ['stopping', null, ['dispatch-running']],
  ['stop_unknown', null, ['dispatch-running']]
])('a %s worker with chat agent %s blocks the move with %j', async (state, agent, expected) => {
  await expect(blockers(state, agent)).resolves.toEqual(expected)
})

it.each([
  ['working', 'agent-working'],
  ['unverifiable', 'unverifiable']
] as const)('a lost worker whose chat is %s still blocks', async (state, kind) => {
  const chat = { sessionId: 's1', workspaceId: 'wt-moving', title: null, state }
  await expect(blockers('ready', 'stopped', [chat])).resolves.toEqual([kind])
})

const PANE = 'f8768c74-9fdd-4a08-82c2-b68c9fbcb133:0b9f6c0e-52a1-4a5e-9d3e-6a1f0c2d7e11'

// The daemon answers `no-children` for a wsl.exe alone in its job, whatever runs in the distro.
it.each<[string, string | null, string | null, WslGuestPaneForeground | null, string[]]>([
  ['a server in the distro', 'wsl.exe', 'Ubuntu', 'process-running', ['process-running']],
  ['an idle guest shell', 'wsl.exe', 'Ubuntu', 'shell-idle', []],
  ['no answer from the distro', 'wsl.exe', 'Ubuntu', null, ['unverifiable']],
  ['an unnamed process', null, 'Ubuntu', 'process-running', ['process-running']],
  ['an unknown distro', 'wsl.exe', null, null, ['unverifiable']],
  ['no name and no distro', null, null, null, ['unverifiable']],
  ['an idle PowerShell in a distro folder', 'powershell.exe', 'Ubuntu', null, []],
  ['an idle PowerShell', 'powershell.exe', null, null, []]
])('a childless terminal with %s', async (_name, foregroundProcess, wslDistro, guest, expected) => {
  const gate = assessWslMoveTerminals(
    await collectWslMoveGateInputs(
      {
        listTerminals: () => [
          { ptyId: 'p1', workspaceId: 'wt', paneKey: PANE, wslDistro, foregroundAgent: null }
        ],
        liveSessions: async () => ['p1'],
        inspect: async () => ({
          foregroundProcess,
          hasChildProcesses: false,
          childProcessEvidence: 'no-children'
        }),
        guestForegrounds: async () => new Map(guest ? [[PANE, guest]] : []),
        agentRows: () => [],
        scrollbackBytes: async () => 0,
        chats: async () => [],
        automationRuns: () => [],
        dispatches: async () => []
      },
      { workspaceIds: ['wt'], workspaceKeys: new Set(['wt']) }
    )
  )
  expect(gate.verdict === 'blocked' ? gate.blockers.map(({ kind }) => kind) : []).toEqual(expected)
})

it.each<[string, readonly string[] | null, string[]]>([
  ['holds only the listed terminal', ['p1'], []],
  ['no longer holds the listed terminal', [], []],
  ['holds one the list lacks', ['p1', 'p2'], ['pty:p2']],
  ['does not answer', null, ['terminal-census']]
])('a terminal service that %s', async (_name, live, unchecked) => {
  const { panes } = await collectWslMoveGateInputs(
    {
      listTerminals: () => [
        { ptyId: 'p1', workspaceId: 'wt', paneKey: PANE, wslDistro: null, foregroundAgent: null }
      ],
      liveSessions: async () => live,
      inspect: async () => ({
        foregroundProcess: 'powershell.exe',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      }),
      agentRows: () => [],
      scrollbackBytes: async () => 0,
      chats: async () => [],
      automationRuns: () => [],
      dispatches: async () => []
    },
    { workspaceIds: ['wt'], workspaceKeys: new Set(['wt']) }
  )
  expect(
    panes.flatMap(({ foreground, paneKey }) => (foreground === 'unverifiable' ? paneKey : []))
  ).toEqual(unchecked)
})

it.each<[string, string | null, WslGuestPaneForeground | null, string[]]>([
  ['in a distro folder', 'Ubuntu', 'unverifiable', ['agent-not-resumable']],
  ['with no distro', null, null, ['agent-not-resumable']],
  ['whose agent the distro names', 'Ubuntu', { agent: 'claude' }, []]
])('an agent at rest in a terminal %s', async (_name, wslDistro, guest, expected) => {
  const gate = assessWslMoveTerminals(
    await collectWslMoveGateInputs(
      {
        listTerminals: () => [
          {
            ptyId: 'p1',
            workspaceId: 'wt',
            paneKey: PANE,
            wslDistro,
            foregroundAgent: 'claude'
          }
        ],
        liveSessions: async () => ['p1'],
        inspect: async () => ({
          foregroundProcess: 'claude.exe',
          hasChildProcesses: true,
          childProcessEvidence: 'children'
        }),
        guestForegrounds: async () => new Map(guest ? [[PANE, guest]] : []),
        agentRows: (paneKey) => [
          {
            paneKey,
            state: 'done',
            prompt: '',
            agentType: 'claude',
            providerSession: { key: 'session_id', id: '0b9f6c0e-52a1-4a5e-9d3e-6a1f0c2d7e11' },
            receivedAt: 1,
            stateStartedAt: 1,
            connectionId: null
          }
        ],
        scrollbackBytes: async () => 0,
        chats: async () => [],
        automationRuns: () => [],
        dispatches: async () => []
      },
      { workspaceIds: ['wt'], workspaceKeys: new Set(['wt']) }
    )
  )
  expect(gate.verdict === 'blocked' ? gate.blockers.map(({ kind }) => kind) : []).toEqual(expected)
})

it.each<[string, readonly string[], Record<string, string> | undefined]>([
  ['alone', [], { [PANE]: 'opencode_service' }],
  ['beside a server', ['30 (node) S 10 30 10 0'], undefined],
  ['beside its window', ['30 (opencode) S 10 30 10 0'], undefined]
])(
  "OpenCode's background service %s still blocks, named only when alone",
  async (_name, others, causes) => {
    const table = [
      'ORCA_PROCESS_TABLE_BEGIN',
      '10 (bash) S 1 10 10 0',
      '20 (opencode) S 1 20 20 0',
      ...others,
      'ORCA_PROCESS_TABLE_TAGGED',
      `10\t1\t${PANE}\t\t/home/dev/app`,
      `20\t3\t${PANE}\topencode-service\t/home/dev`,
      'ORCA_PROCESS_TABLE_END'
    ].join('\n')
    const guest = classifyWslGuestPaneForeground(parseWslGuestPaneProcesses(table) ?? [], PANE)
    const gate = assessWslMoveTerminals(
      await collectWslMoveGateInputs(
        {
          listTerminals: () => [
            {
              ptyId: 'p1',
              workspaceId: 'wt',
              paneKey: PANE,
              wslDistro: 'Ubuntu',
              foregroundAgent: null
            }
          ],
          liveSessions: async () => ['p1'],
          inspect: async () => ({
            foregroundProcess: 'wsl.exe',
            hasChildProcesses: false,
            childProcessEvidence: 'no-children'
          }),
          guestForegrounds: async () => new Map([[PANE, guest]]),
          agentRows: () => [],
          scrollbackBytes: async () => 0,
          chats: async () => [],
          automationRuns: () => [],
          dispatches: async () => []
        },
        { workspaceIds: ['wt'], workspaceKeys: new Set(['wt']) }
      )
    )
    expect(gate.verdict === 'blocked' ? gate.blockers : []).toEqual([
      { kind: 'process-running', ids: [PANE], actions: ['end', 'skip-project'], causes }
    ])
  }
)
