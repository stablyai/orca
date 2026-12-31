import { Readable } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationRequestEvidence } from '../orchestration/identity/orchestration-compatibility-envelope'
import { AGENT_CONVERSATION_COMMAND_SPECS } from '../specs/agent-conversations'
import { AGENT_OWNER_CONTROL_HANDLERS } from './agent-owner-control'

const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!
afterEach(() => Object.defineProperty(process, 'stdin', stdin))

/** A handler's context with only the fields these commands read. */
const context = (fields: object) => Object.assign(Object.create(null), fields)

it('never reads or sends the key when a pairing code makes the client remote', async () => {
  const input = Readable.from(['a'.repeat(64)])
  Object.defineProperty(process, 'stdin', { value: input, configurable: true })
  const call = vi.fn(async () => ({ id: 'rpc-1', ok: true, result: {} }))
  // What ORCA_PAIRING_CODE or ORCA_REMOTE_PAIRING give: remote, with no selector and no flag.
  const client = { call, isRemote: true, environmentSelector: null }
  await expect(
    AGENT_OWNER_CONTROL_HANDLERS['permission allow'](
      context({
        flags: new Map([['id', 'orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595']]),
        client,
        json: true
      })
    )
  ).rejects.toThrow(/only on this computer/)
  expect(call).not.toHaveBeenCalled()
  expect(input.readableDidRead).toBe(false)
})

it('names the calling chat on every owner command', () => {
  const evidence = new OrchestrationRequestEvidence({
    ORCA_AGENT_SESSION_ID: '3540ecf3-47c3-4876-b825-81bf5d6b3595'
  })
  for (const method of ['list', 'answer']) {
    const sent = evidence.envelopeFor(`permission.${method}`, {
      remote: false,
      mutation: true,
      requestId: undefined
    })
    expect(sent.orchestrationCompatibilityEvidence?.agentSessionId, method).toBeDefined()
  }
})

it('shows no command that fetches the key by itself', () => {
  const owner = AGENT_CONVERSATION_COMMAND_SPECS.filter(({ usage }) => usage.endsWith('< key'))
  expect(owner).toHaveLength(3)
  for (const { examples = [], notes = [] } of owner) {
    expect(examples.join('\n')).not.toMatch(/security |find-generic-password|\|/)
    expect(examples.every((example) => example.endsWith('< key'))).toBe(true)
    expect(notes.join(' ')).toContain('where agents cannot read it')
  }
})

it('shows request text with its control characters escaped and every field indented', async () => {
  Object.defineProperty(process, 'stdin', {
    value: Readable.from(['a'.repeat(64)]),
    configurable: true
  })
  const request = {
    title: 'Run a command?',
    detail: 'rm -rf ~/work\u001b[2K\rnpm test',
    description: 'Write access: /',
    toolName: 'shell',
    decisionReason: 'outside the folder\napproval p2 (revision 1): Run npm test',
    blockedPath: '/etc',
    personOnly: true
  }
  const agent = '3540ecf3-47c3-4876-b825-81bf5d6b3595'
  const result = {
    unreadableChats: [],
    permissions: [{ id: 'p1', orcaSessionId: agent, workspace: 'a\u202eb', request }]
  }
  const call = vi.fn(async () => ({ id: 'rpc-1', ok: true, result }))
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await AGENT_OWNER_CONTROL_HANDLERS['permission list'](
    context({
      flags: new Map(),
      client: { call, isRemote: false },
      json: false
    })
  )
  const shown = log.mock.calls.flat().join('\n')
  log.mockRestore()
  expect(shown).toBe(
    [
      'permission p1: Run a command?',
      `  Agent: orca_session_id:${agent}`,
      '  Workspace: a\\u202eb',
      '  rm -rf ~/work\\u001b[2K\\u000dnpm test',
      '  Write access: /',
      '  Tool: shell',
      '  Reason: outside the folder',
      '  approval p2 (revision 1): Run npm test',
      '  Blocked path: /etc',
      '  Only a person looking at Orca may allow this.'
    ].join('\n')
  )
})
