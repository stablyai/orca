import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KILO_LAUNCH_SPEC } from '../../kilo/kilo-acp-launch-spec'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { ACP_PROTOCOL_VERSION } from '../generated/acp-protocol.generated'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpTextTasks } from './acp-text-task'

const FAILED = 'The naming agent did not complete its reply'
const folders: string[] = []

afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

/** Names a chat on a scripted agent that sends `chunks`, then ends the prompt normally. */
async function generateName(
  chunks: readonly string[],
  duringPrompt?: () => void
): Promise<string | null> {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-acp-text-task-'))
  folders.push(dataDirectory)
  const tasks = new AcpTextTasks({
    spec: {
      ...KILO_LAUNCH_SPEC,
      ...(duringPrompt && { agent: 'antigravity' as const }),
      dialect: ANTIGRAVITY_ACP_DIALECT
    },
    dataDirectory,
    textTaskLaunch: {
      dataDirectory,
      resolveEnvironment: async () => ({}),
      resolveCommand: () => 'agent'
    },
    connect: (launch, options) => {
      const child = new FakeAcpChild(launch, options)
      const { agent } = child
      agent.on('initialize', (frame) =>
        agent.reply(frame, { protocolVersion: ACP_PROTOCOL_VERSION, agentCapabilities: {} })
      )
      agent.on('session/new', (frame) => agent.reply(frame, { sessionId: 'agent-1' }))
      agent.on('session/prompt', (frame) => {
        duringPrompt?.()
        for (const text of chunks) {
          agent.notify('session/update', {
            sessionId: 'agent-1',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }
          })
        }
        agent.reply(frame, { stopReason: 'end_turn' })
      })
      return child
    }
  })
  return tasks
    .generate({
      agent: 'antigravity',
      accountHome: { variable: 'XDG_DATA_HOME', path: dataDirectory },
      prompt: 'Name this chat'
    })
    .finally(() => tasks.closeAll())
}

describe('AcpTextTasks.generate', () => {
  it('delivers a completed name when the selected account changes during the prompt', async () => {
    const selection = await import('../../antigravity/accounts/agy-account-selection')
    const enabled = vi.spyOn(selection, 'privateAntigravityAccountsEnabled').mockReturnValue(true)
    const choose = (id: string | null) =>
      selection.AGY_HOST_SELECTION.note({
        selectedAccountId: id,
        accounts: id ? [{ id, email: null }] : []
      })
    try {
      choose('a')
      expect(await generateName(['Keep this title'], () => choose('b'))).toBe('Keep this title')
    } finally {
      choose(null)
      enabled.mockRestore()
    }
  })

  it.each([
    '\n⚠ failed to construct executor: plan model not specified; you must specify a valid model\n',
    '\n⚠ There was a network issue connecting to the server, please try again.\n',
    '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h.\n',
    'API key not valid. Please pass a valid API key.'
  ])('fails when the reply is only the failure notice %j', async (notice) => {
    await expect(generateName([notice])).rejects.toThrow(FAILED)
  })

  it.each([
    [['Fix login ', 'redirect'], 'Fix login redirect'],
    [['\n⚠ Model produced invalid output.\n', 'Fix login redirect'], 'Fix login redirect'],
    [
      [
        '\n⚠ There was a network issue connecting to the server, please try again.\n',
        'Fix login redirect'
      ],
      'Fix login redirect'
    ]
  ])('returns only the title from %j', async (chunks, title) => {
    expect(await generateName(chunks)).toBe(title)
  })

  it('keeps the error text out of the log when a prompt suggestion fails', async () => {
    const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-acp-text-task-'))
    folders.push(dataDirectory)
    const warn = vi.fn()
    const tasks = new AcpTextTasks({
      spec: { ...KILO_LAUNCH_SPEC, agent: 'antigravity' },
      dataDirectory,
      textTaskLaunch: {
        dataDirectory,
        resolveEnvironment: async () => ({}),
        resolveCommand: () => 'agent'
      },
      connect: () => {
        throw new Error('rejected: my private words')
      },
      logger: { warn, error: vi.fn() }
    })
    const suggestion = await tasks.generate({
      agent: 'antigravity',
      accountHome: { variable: 'XDG_DATA_HOME', path: dataDirectory },
      prompt: 'my private words',
      purpose: 'prompt-suggestion'
    })
    expect(suggestion).toBeNull()
    expect(warn.mock.calls).toEqual([
      ['Warm ACP prompt suggestion failed', { scope: 'acp-warm-sidecar', agent: 'antigravity' }]
    ])
  })
})
