import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'
import { lookAroundOutputPage } from './live-output-page'
import type { BotItem } from '../../shared/bots/bot-items'
import type { RuntimeWorktreePsSummary } from '../../shared/worktree/catalog/runtime-worktree-contracts'

const NOW = Date.UTC(2026, 0, 1)

const item: BotItem = {
  uid: 'fixture-item',
  number: 1,
  owner: { botId: 'fixture-bot', name: 'Fixture' },
  title: 'Synthetic item',
  description: null,
  doneMeans: null,
  status: 'working',
  chat: { id: 'fixture-chat', kind: 'home', title: null },
  madeBy: null,
  question: null,
  closeNote: null,
  wait: null,
  links: [],
  version: 2,
  lastEventId: 'e2',
  othersLastEventId: 'e2',
  snoozedUntil: null,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1,
  closedAt: null
}

const workspace: RuntimeWorktreePsSummary = {
  worktreeId: 'fixture::first',
  repoId: 'fixture',
  repo: 'fixture',
  path: '/fixture/first',
  branch: 'first',
  isArchived: false,
  isMainWorktree: false,
  hasHostSidebarActivity: false,
  parentWorktreeId: null,
  childWorktreeIds: [],
  displayName: 'First workspace',
  workspaceStatus: 'in-progress',
  sortOrder: 0,
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  linkedGitLabMR: null,
  linkedGitLabIssue: null,
  comment: '',
  isPinned: false,
  isActive: false,
  unread: false,
  liveTerminalCount: 0,
  hasAttachedPty: false,
  lastOutputAt: null,
  lastActivityAt: NOW,
  preview: `${'0123456789'.repeat(320)}${'🧪\\"'.repeat(4000)}`,
  status: 'inactive',
  agents: [
    {
      paneKey: 'fixture-pane',
      parentPaneKey: null,
      state: 'done',
      agentType: 'claude',
      prompt: '',
      taskTitle: null,
      displayName: null,
      lastAssistantMessage: null,
      toolName: null,
      toolInput: null,
      interrupted: false,
      stateStartedAt: NOW,
      updatedAt: NOW
    }
  ]
}

const itemView = {
  item,
  events: ['🧪\\"'.repeat(4000), 'ITEM_TAIL_MARKER'].map((text, index) => ({
    id: `e${index + 2}`,
    kind: 'commented',
    actor: { kind: 'bot', botId: 'fixture-bot', chatId: 'fixture-chat' },
    data: { text },
    at: 1
  }))
}
const workspaceView = {
  worktrees: [
    workspace,
    {
      ...workspace,
      worktreeId: 'fixture::last',
      lastActivityAt: NOW - 60_000,
      displayName: 'WORKSPACE_TAIL_MARKER',
      preview: '',
      agents: []
    }
  ],
  totalCount: 2,
  truncated: false
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  process.exitCode = undefined
})

it.each([
  {
    args: ['bot', 'item', 'show', '1', '--after', 'e1'],
    read: 'bots.items.show',
    params: { item: '1', after: 'e1' },
    tail: 'ITEM_TAIL_MARKER'
  },
  {
    args: ['worktree', 'ps', '--since', '7d'],
    read: 'worktree.ps',
    params: { limit: 2000 },
    tail: 'WORKSPACE_TAIL_MARKER'
  }
])(
  'round-trips oversized $read through the CLI in both formats',
  async ({ args, read, params, tail }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    const rpc = vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method) => {
      const result = {
        'bots.items.show': itemView,
        'worktree.ps': workspaceView,
        'bots.roster': { bots: [] }
      }[method]
      if (!result) {
        throw new Error(`unexpected RPC: ${method}`)
      }
      return { id: 'call', ok: true, result, _meta: { runtimeId: 'fixture' } }
    })
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
    async function run(argv: string[]): Promise<string> {
      stdout.mockClear()
      await runCliMain(argv, process.cwd())
      expect(process.exitCode).toBeUndefined()
      expect(stdout).toHaveBeenCalledTimes(1)
      const output: unknown = stdout.mock.calls[0]?.[0]
      if (typeof output !== 'string') {
        throw new Error('Expected CLI stdout to contain one string')
      }
      return output
    }
    for (const json of [false, true]) {
      const command = json ? [...args, '--json'] : args
      const workspaceText = read === 'worktree.ps' && !json
      if (workspaceText) {
        clock.mockReturnValue(NOW + 9 * 60_000)
      }
      const full = await run(command)
      const baseline = workspaceText
        ? full
            .replaceAll('9m ago', 'at 2026-01-01T00:00:00.000Z')
            .replace('10m ago', 'at 2025-12-31T23:59:00.000Z')
        : full
      expect(Buffer.byteLength(full)).toBeGreaterThan(4096)
      expect(full).toContain(tail)
      expect(Buffer.from(full).subarray(0, 4096).toString()).not.toContain(tail)
      const fragments: string[] = []
      let offset: number | null = 0
      while (offset !== null) {
        expect(fragments.length).toBeLessThan(64)
        rpc.mockClear()
        const output = await run([...command, '--output-offset', String(offset)])
        expect(rpc.mock.calls.filter(([method]) => method === read)).toEqual([[read, params]])
        expect(Buffer.byteLength(`${output}\n`)).toBeLessThan(4096)
        if (json) {
          const page: { text: string; nextOffset: number | null } = JSON.parse(output)
          fragments.push(page.text)
          offset = page.nextOffset
        } else {
          const footer = /\n\n(?:More: --output-offset (\d+)|End of output\.)$/.exec(output)
          expect(footer).not.toBeNull()
          fragments.push(output.slice(0, footer!.index))
          offset = footer![1] === undefined ? null : Number(footer![1])
          if (workspaceText) {
            clock.mockReturnValue(NOW + 10 * 60_000)
          }
        }
      }
      expect(fragments.length).toBeGreaterThan(1)
      expect(fragments.join('')).toBe(baseline)
      expect(fragments.join('').split(tail)).toHaveLength(2)
      if (workspaceText) {
        expect(full).toContain('active 9m ago')
        expect(full).toContain(', 9m ago')
        const later = await run(command)
        expect(later).toContain('active 10m ago')
        expect(later).toContain(', 10m ago')
      }
    }
  }
)

it('does not emit an empty continuation at an exact boundary or accept invalid byte offsets', () => {
  const output = Buffer.from(`${'a'.repeat(3068)}🧪`)
  expect(lookAroundOutputPage(output, 0)).toEqual({ text: output.toString() })
  for (const offset of [-1, 0.5, 3070, 3072, 3073]) {
    expect(lookAroundOutputPage(output, offset)).toBeNull()
  }
})
