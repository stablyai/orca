import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { runCliMain } from '../cli-main'
import { RuntimeClient } from '../runtime/client'
import * as environments from '../../shared/remote-runtime/host-store/runtime-environment-store'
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
        : json
          ? full.replace('"id": "call"', `"id": "${read}"`)
          : full
      expect(Buffer.byteLength(full)).toBeGreaterThan(4096)
      expect(full).toContain(tail)
      expect(Buffer.from(full).subarray(0, 4096).toString()).not.toContain(tail)
      const fragments: string[] = []
      let offset: string | null = '0'
      while (offset !== null) {
        expect(fragments.length).toBeLessThan(64)
        rpc.mockClear()
        const output = await run([...command, '--output-offset', offset])
        expect(rpc.mock.calls.filter(([method]) => method === read)).toEqual([[read, params]])
        expect(Buffer.byteLength(`${output}\n`)).toBeLessThan(4096)
        if (json) {
          const page: {
            text: string
            nextOffset: number | null
            nextAt?: number
            nextOutputOffset: string | null
          } = JSON.parse(output)
          fragments.push(page.text)
          offset = page.nextOutputOffset
          expect(offset === null).toBe(page.nextOffset === null)
          if (offset !== null) {
            expect(offset).toMatch(/^\d+:\d+:[a-f0-9]{64}$/)
            expect(page.nextAt).toBe(read === 'worktree.ps' ? NOW + 10 * 60_000 : NOW)
          }
        } else {
          const footer =
            /\n\n(?:More: --output-offset (\d+(?::\d+(?::[a-f0-9]{64})?)?)|End of output\.)$/.exec(
              output
            )
          expect(footer).not.toBeNull()
          fragments.push(output.slice(0, footer!.index))
          offset = footer![1] ?? null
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

it.each([
  {
    args: ['worktree', 'ps', '--since', '7d'],
    method: 'worktree.ps',
    expiringText: 'Expiring workspace',
    tail: 'WORKSPACE_TAIL_MARKER',
    result: {
      ...workspaceView,
      worktrees: [
        {
          ...workspace,
          displayName: 'Expiring workspace',
          lastActivityAt: NOW - 604_800_000,
          agents: []
        },
        {
          ...workspaceView.worktrees[1],
          lastActivityAt: NOW - 604_860_000,
          preview: 'Retained 🧪'.repeat(500),
          agents: [
            {
              ...workspace.agents[0],
              state: 'working',
              lastAssistantMessage: 'WORKSPACE_TAIL_MARKER'
            }
          ],
          displayName: 'Retained workspace'
        }
      ]
    }
  },
  {
    args: ['bot', 'item', 'show', '1', '--after', 'e1'],
    method: 'bots.items.show',
    expiringText: 'Snoozed by your owner',
    tail: 'ITEM_TAIL_MARKER',
    result: {
      ...itemView,
      item: { ...item, snoozedUntil: NOW + 1, description: 'Description 🧪'.repeat(500) }
    }
  }
])(
  'keeps $method page boundaries across expiration',
  async ({ args, method, expiringText, tail, result }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (name) => {
      if (name !== method) {
        throw new Error(`unexpected RPC: ${name}`)
      }
      return { id: 'call', ok: true, result, _meta: { runtimeId: 'fixture' } }
    })
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
    async function collect(advanceClock: boolean): Promise<string> {
      clock.mockReturnValue(NOW)
      const fragments: string[] = []
      let next = ['--output-offset', '0']
      while (next.length) {
        expect(fragments.length).toBeLessThan(64)
        stdout.mockClear()
        await runCliMain([...args, ...next], process.cwd())
        expect(process.exitCode).toBeUndefined()
        expect(stdout).toHaveBeenCalledTimes(1)
        const output = String(stdout.mock.calls[0][0])
        expect(Buffer.byteLength(`${output}\n`)).toBeLessThan(4096)
        const footer =
          /\n\n(?:More: (--output-offset \d+(?::\d+(?::[a-f0-9]{64})?)?)|End of output\.)$/.exec(
            output
          )
        expect(footer).not.toBeNull()
        fragments.push(output.slice(0, footer!.index))
        next = footer![1]?.split(' ') ?? []
        if (advanceClock) {
          clock.mockReturnValue(NOW + 1)
        }
      }
      return fragments.join('')
    }
    const baseline = await collect(false)
    expect(Buffer.byteLength(baseline)).toBeGreaterThan(4096)
    expect(baseline).toContain(expiringText)
    expect(baseline.split(tail)).toHaveLength(2)
    const actual = await collect(true)
    expect({ bytes: Buffer.byteLength(actual), tailCount: actual.split(tail).length - 1 }).toEqual({
      bytes: Buffer.byteLength(baseline),
      tailCount: 1
    })
    expect(actual).toBe(baseline)
    stdout.mockClear()
    await runCliMain(args, process.cwd())
    expect(String(stdout.mock.calls[0][0])).not.toContain(expiringText)
  }
)

it.each([false, true])(
  'rejects changed paired coverage without emitting a page (JSON: %s)',
  async (json) => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    const peerId = '00000000-0000-4000-8000-000000000001'
    vi.spyOn(environments, 'listEnvironments').mockResolvedValue([
      {
        id: peerId,
        name: 'Synthetic peer',
        createdAt: NOW,
        updatedAt: NOW,
        lastUsedAt: null,
        runtimeId: null,
        endpoints: [
          {
            id: 'fixture-endpoint',
            kind: 'websocket',
            label: 'Synthetic endpoint',
            endpoint: 'ws://example.invalid',
            deviceToken: 'fixture',
            publicKeyB64: 'fixture'
          }
        ],
        preferredEndpointId: 'fixture-endpoint'
      }
    ])
    function rows(label: string, count: number, startAge: number) {
      return Array.from({ length: count }, (_, i) => ({
        ...workspace,
        worktreeId: `fixture::${label}-${i}`,
        displayName: `${label}-${i}`,
        lastActivityAt: NOW - startAge - i,
        preview: `${label}-${i} ${'abc'.repeat(20)}`,
        agents: []
      }))
    }
    const local = rows('LOCAL', 40, 60_000)
    const peer = rows('PEER', 5, 1)
    local[39].preview += ' UNIQUE_TAIL'
    let responding = true
    let request = 0
    vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async function (
      this: RuntimeClient,
      method
    ) {
      if (method !== 'worktree.ps') {
        throw new Error(`unexpected RPC: ${method}`)
      }
      const remote = this.environmentSelector === peerId
      if (remote && !responding) {
        throw new Error('Synthetic peer unavailable')
      }
      const worktrees = remote ? peer : local
      return {
        id: `request-${++request}`,
        ok: true,
        result: {
          worktrees,
          totalCount: worktrees.length,
          truncated: false,
          ...(remote
            ? {}
            : { hostScope: { hostIds: ['local'], omittedHostIds: [`runtime:${peerId}`] } })
        },
        _meta: { runtimeId: 'fixture' }
      }
    })
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
    const args = ['worktree', 'ps', '--since', '7d', ...(json ? ['--json'] : [])]
    async function run(present: boolean, cursor?: string) {
      responding = present
      stdout.mockClear()
      stderr.mockClear()
      process.exitCode = 0
      await runCliMain(
        cursor === undefined ? args : [...args, '--output-offset', cursor],
        process.cwd()
      )
    }
    async function page(present: boolean, cursor: string) {
      await run(present, cursor)
      expect(stderr).not.toHaveBeenCalled()
      expect(process.exitCode).toBe(0)
      expect(stdout).toHaveBeenCalledTimes(1)
      const output = String(stdout.mock.calls[0][0])
      expect(Buffer.byteLength(`${output}\n`)).toBeLessThan(4096)
      if (json) {
        const result: { text: string; nextOffset: number | null; nextOutputOffset: string | null } =
          JSON.parse(output)
        expect(result.nextOutputOffset === null).toBe(result.nextOffset === null)
        return { text: result.text, next: result.nextOutputOffset }
      }
      const footer = /\n\n(?:More: --output-offset (\S+)|End of output\.)$/.exec(output)
      expect(footer).not.toBeNull()
      return { text: output.slice(0, footer!.index), next: footer![1] ?? null }
    }
    async function collect(present: boolean) {
      const first = await page(present, '0')
      let next = first.next
      const pages = [first.text]
      while (next !== null) {
        expect(pages.length).toBeLessThan(64)
        const result = await page(present, next)
        pages.push(result.text)
        next = result.next
      }
      const full = pages.join('')
      expect(Buffer.byteLength(full)).toBeGreaterThan(4096)
      expect(full.split('UNIQUE_TAIL')).toHaveLength(2)
      expect(full.includes('PEER-0')).toBe(present)
      await run(present)
      expect(process.exitCode).toBe(0)
      const baseline = String(stdout.mock.calls[0][0])
      if (json) {
        expect(JSON.parse(full)).toEqual({ ...JSON.parse(baseline), id: 'worktree.ps' })
      } else {
        expect(full.replaceAll(/active at \S+/g, 'active TIME')).toBe(
          baseline.replaceAll(/active [01]m ago/g, 'active TIME')
        )
      }
      return first
    }
    const both = await collect(true)
    const localOnly = await collect(false)
    const offset = String(json ? 1536 : 3072)
    for (const first of [both, localOnly]) {
      expect(first.next?.split(':').slice(0, 2)).toEqual([offset, String(NOW)])
    }
    expect(both.text).not.toBe(localOnly.text)
    for (const [present, first] of [
      [false, both],
      [true, localOnly]
    ] as const) {
      await run(present, first.next!)
      expect(process.exitCode).toBe(1)
      const restart = 'Output changed; discard previous pages and restart with --output-offset 0'
      if (json) {
        expect(stdout).toHaveBeenCalledTimes(1)
        const response = JSON.parse(String(stdout.mock.calls[0][0]))
        expect(response.ok).toBe(false)
        expect(response.error.message).toBe(restart)
        expect(response).not.toHaveProperty('text')
        expect(response).not.toHaveProperty('nextOutputOffset')
      } else {
        expect(stdout).not.toHaveBeenCalled()
        expect(stderr).toHaveBeenCalledWith(restart)
      }
      await collect(present)
    }
  }
)

it.each([false, true])(
  'rejects item details changed after the first page (JSON: %s)',
  async (json) => {
    vi.spyOn(Date, 'now').mockReturnValue(NOW)
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
    const comments = Array.from({ length: 60 }, (_, i) => ({
      ...itemView.events[0],
      id: `e${i + 2}`,
      data: { text: `activity-${i} ${'abc'.repeat(20)}` }
    }))
    const before: { item: BotItem; events: unknown[] } = {
      item: { ...item, status: 'waiting', chat: { id: 'chat-a', kind: 'chat', title: 'Chat A' } },
      events: comments
    }
    // Same-length words keep the old byte offset valid after the change.
    const after: typeof before = {
      item: {
        ...before.item,
        status: 'planned',
        chat: { id: 'chat-b', kind: 'chat', title: 'Chat B' },
        version: 3
      },
      events: [
        ...comments,
        {
          ...comments[0],
          id: 'e62',
          kind: 'status',
          data: { from: 'waiting', to: 'planned', note: 'ITEM_CHANGE_MARKER' }
        }
      ]
    }
    let current = before
    vi.spyOn(RuntimeClient.prototype, 'call').mockImplementation(async (method) => {
      if (method !== 'bots.items.show') {
        throw new Error(`unexpected RPC: ${method}`)
      }
      return { id: randomUUID(), ok: true, result: current, _meta: { runtimeId: 'fixture' } }
    })
    const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
    const args = ['bot', 'item', 'show', '1', '--after', 'e1', ...(json ? ['--json'] : [])]
    async function run(cursor?: string) {
      stdout.mockClear()
      stderr.mockClear()
      process.exitCode = 0
      await runCliMain(
        cursor === undefined ? args : [...args, '--output-offset', cursor],
        process.cwd()
      )
    }
    async function page(cursor: string) {
      await run(cursor)
      expect(stderr).not.toHaveBeenCalled()
      expect(process.exitCode).toBe(0)
      expect(stdout).toHaveBeenCalledTimes(1)
      const output = String(stdout.mock.calls[0][0])
      expect(Buffer.byteLength(`${output}\n`)).toBeLessThan(4096)
      if (json) {
        const result: { text: string; nextOutputOffset: string | null } = JSON.parse(output)
        return { text: result.text, next: result.nextOutputOffset }
      }
      const footer = /\n\n(?:More: --output-offset (\S+)|End of output\.)$/.exec(output)
      expect(footer).not.toBeNull()
      return { text: output.slice(0, footer!.index), next: footer![1] ?? null }
    }
    async function collect(view: typeof before) {
      current = view
      const first = await page('0')
      const pages = [first.text]
      let next = first.next
      while (next !== null) {
        expect(pages.length).toBeLessThan(64)
        const result = await page(next)
        pages.push(result.text)
        next = result.next
      }
      const full = pages.join('')
      expect(pages.length).toBeGreaterThan(1)
      expect(full.split('activity-59 ')).toHaveLength(2)
      await run()
      const baseline = String(stdout.mock.calls[0][0])
      if (json) {
        expect(JSON.parse(full)).toEqual({ ...JSON.parse(baseline), id: 'bots.items.show' })
      } else {
        expect(full).toBe(baseline)
      }
      return first
    }
    const first = await collect(before)
    expect(first.text).toContain(json ? '"waiting"' : 'Waiting')
    await collect(after)
    current = after
    await run(first.next!)
    const restart = 'Output changed; discard previous pages and restart with --output-offset 0'
    expect(process.exitCode).toBe(1)
    if (json) {
      expect(stdout).toHaveBeenCalledTimes(1)
      const response = JSON.parse(String(stdout.mock.calls[0][0]))
      expect(response.ok).toBe(false)
      expect(response.error.message).toBe(restart)
      expect(response).not.toHaveProperty('text')
    } else {
      expect(stdout).not.toHaveBeenCalled()
      expect(stderr).toHaveBeenCalledWith(restart)
    }
    await collect(after)
  }
)

it('does not emit an empty continuation at an exact boundary or accept invalid byte offsets', () => {
  const output = Buffer.from(`${'a'.repeat(3068)}🧪`)
  expect(lookAroundOutputPage(output, 0)).toEqual({ text: output.toString() })
  for (const offset of [-1, 0.5, 3070, 3072, 3073]) {
    expect(lookAroundOutputPage(output, offset)).toBeNull()
  }
})
