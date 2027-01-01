import { expect, it } from 'vitest'
import { agentCopyMenuRows } from './agent-copy-menu-rows'
import { buildNewTabAgentMenuRows } from './agent-launch-picker-rows'

it('offers a copy as a chat and a CLI where its agent is, and nowhere else', () => {
  const copy = (id: string, agent: 'claude' | 'codex' | 'aider' | 'grok') => ({
    id,
    name: id,
    agent
  })
  const rows = agentCopyMenuRows(
    [
      { kind: 'chat', agent: 'claude' },
      { kind: 'chat-unavailable', agent: 'codex', reason: 'wsl' },
      { kind: 'cli', agent: 'grok' }
    ],
    [
      copy('claude.a', 'claude'),
      copy('codex.b', 'codex'),
      copy('aider.c', 'aider'),
      copy('grok.d', 'grok')
    ],
    ['claude', 'codex', 'grok']
  )
  expect(rows.map((row) => `${row.kind}:${row.copy?.id}`)).toEqual([
    'chat:claude.a',
    'cli:claude.a',
    'cli:codex.b',
    'cli:grok.d'
  ])
})

it("leads with a chat only when the copy's own Chat | CLI choice says chat, and hides turned-off copies", () => {
  const rows = agentCopyMenuRows(
    [{ kind: 'chat', agent: 'claude' }],
    [
      { id: 'claude.chat', name: 'Chat', agent: 'claude', chat: true },
      { id: 'claude.cli', name: 'CLI', agent: 'claude', chat: false },
      { id: 'claude.off', name: 'Off', agent: 'claude', disabled: true }
    ],
    ['claude'],
    { nativeChatProviders: { claude: false } }
  )
  expect(
    rows.map((row) => `${row.kind}:${row.copy?.id}${'chat' in row && row.chat ? '+chat' : ''}`)
  ).toEqual(['chat:claude.chat', 'cli:claude.chat', 'cli:claude.cli+chat'])
})

it("does not offer this desktop's copies on a paired host, which would refuse their ids", () => {
  const rows = agentCopyMenuRows(
    [{ kind: 'chat', agent: 'claude', executionHostId: 'runtime:paired' }],
    [{ id: 'claude.a', name: 'A', agent: 'claude' }],
    ['claude']
  )
  expect(rows).toEqual([])
})

it("offers no copy on a paired host's menu that lists no row of the copy's agent", () => {
  const copies = [{ id: 'claude.a', name: 'A', agent: 'claude' as const }]
  // The host detects Claude but turned it off, so only the detection list names it.
  expect(agentCopyMenuRows([], copies, ['claude'], null, 'runtime:paired')).toEqual([])
  expect(agentCopyMenuRows([], copies, ['claude'], null, 'local')).toHaveLength(1)
})

it('lists a copy beside custom agents, and never as a copy of one', () => {
  const rows = buildNewTabAgentMenuRows({
    settings: { nativeChatProviders: { claude: true } },
    detectedOnHost: ['claude'],
    chatAgents: ['claude'],
    customChatAgents: [{ agent: 'claude-work', displayName: 'My ACP' }],
    customCliAgents: [{ agent: 'my-cli', displayName: 'My CLI' }],
    hostChatAnswer: () => 'yes',
    chatProgram: () => 'available'
  })
  expect(rows.map((row) => `${row.kind}:${row.agent}`)).toEqual([
    'chat:claude',
    'chat:claude-work',
    'terminal:my-cli'
  ])
  const copies = agentCopyMenuRows(
    rows,
    [{ id: 'claude.work', name: 'Work', agent: 'claude' }],
    ['claude']
  )
  expect(copies).toEqual([
    { kind: 'chat', agent: 'claude', copy: { id: 'claude.work', name: 'Work' } },
    { kind: 'cli', agent: 'claude', copy: { id: 'claude.work', name: 'Work' } }
  ])
  // A menu with custom agents alone has nothing a Claude copy could run on.
  const customOnly = rows.filter((row) => row.agent !== 'claude')
  expect(
    agentCopyMenuRows(customOnly, [{ id: 'claude.work', name: 'Work', agent: 'claude' }], [])
  ).toEqual([])
})
