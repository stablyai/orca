import { describe, expect, it } from 'vitest'
import { createStructuredChatNamingHandler } from './structured-chat-naming'
import { conversationNameSeed } from '../../shared/source-control/ai/generation/conversation-name-generation'
import { createStructuredAgentSessionLogger } from './agent-session-wire/host/structured-agent-session-logger'
import { agentSessionRecordFixture } from './testing/agent-session-record-test-fixture'
import {
  buildAgentSessionContinuationPrompt,
  type AgentSessionContinuationSource
} from '../../shared/agent-session/conversation-context/agent-session-continuation'
import { prepareAiVaultSessionContinuation } from '../../shared/ai-vault/resume/ai-vault-session-continuation'
import { firstStructuredAgentSessionPrompt } from '../../shared/agent-session/requests/structured-agent-session-first-prompt'
import type {
  StructuredChatNameGeneration,
  StructuredChatNamingDeps
} from './conversation-naming/structured-chat-naming-types'

const SESSION = 'session-1'

function handOff(source: Partial<AgentSessionContinuationSource>, withNextMessage = false): string {
  return buildAgentSessionContinuationPrompt(
    {
      sourceAgent: 'claude',
      sourceKind: 'chat',
      capturedText: 'user: fix the login redirect\nassistant: patched auth.ts',
      sourceWorkingDirectory: '/repo',
      ...source
    },
    'focused',
    withNextMessage
  )!
}

/** Automatic naming of a chat's first message over a store that answers the CAS as the real one does. */
async function autoName(
  submitted: string,
  generation: StructuredChatNameGeneration = null,
  regenerate = false,
  settings: ReturnType<StructuredChatNamingDeps['getSettings']> = {}
) {
  // The journal reader clamps the prompt it hands to naming.
  const firstPrompt = firstStructuredAgentSessionPrompt([
    {
      itemId: 'u1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: submitted }] }
    }
  ])
  let record = agentSessionRecordFixture({ sessionId: SESSION })
  const generatedFrom: string[] = []
  const naming = createStructuredChatNamingHandler({
    getStore: () => ({
      getRecord: (id) => (id === SESSION ? record : null),
      compareAndSetConversationName: async (id, name, expected) => {
        if (id !== SESSION || (record.conversationName ?? null) !== expected) {
          return null
        }
        record = { ...record, conversationName: name ?? undefined }
        return record
      },
      setUserConversationName: async () => {
        throw new Error('not renamed by the user here')
      }
    }),
    getSettings: () => settings,
    readFirstPrompt: async () => firstPrompt,
    readJournalFirstPrompt: async () => firstPrompt,
    workerTaskTitle: () => null,
    generate: async (_record, prompt) => {
      generatedFrom.push(prompt)
      return generation
    },
    onNamed: () => {},
    logger: createStructuredAgentSessionLogger(),
    wait: async () => {}
  })
  naming(
    {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      agent: 'claude',
      status: 'working',
      latestPrompt: submitted,
      updatedAt: 1
    },
    { replay: false, firstInputSubmissionKey: 'submission-1' }
  )
  // Every dependency settles in microtasks, so one macrotask turn finishes the run.
  await new Promise((resolve) => setTimeout(resolve, 0))
  if (regenerate) {
    naming.regenerate(SESSION)
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { name: record.conversationName, generatedFrom }
}

function historyHandOff(title: string): string {
  return buildAgentSessionContinuationPrompt(
    prepareAiVaultSessionContinuation({
      session: {
        agent: 'claude',
        title,
        cwd: '/repo',
        filePath: '/home/u/.claude/projects/repo/s.jsonl',
        lastUserPrompt: 'fix the login redirect',
        previewMessages: [{ role: 'user', text: 'fix the login redirect' }]
      },
      targetWorktreeId: 'w',
      targetWorkspacePath: '/repo'
    }).source,
    'focused'
  )!
}

describe('automatic naming of a hand-off chat', () => {
  it("seeds every hand-off prompt with its source's title and only regenerates a generated name on request", async () => {
    const title = 'Session: `code` 日本語 🚀'
    const prompts = [
      handOff({ sourceTitle: `  ${title}  ` }),
      handOff({ sourceTitle: title }, true),
      handOff({ sourceTitle: title, capturedText: 'x'.repeat(20_000) }),
      handOff({ sourceTitle: title }).replaceAll('\n', '\r\n'),
      historyHandOff(title)
    ]
    for (const prompt of prompts) {
      expect((await autoName(prompt)).name).toBe(title)
      expect(await autoName(prompt, { name: 'Generated' })).toMatchObject({
        name: title,
        generatedFrom: []
      })
      expect((await autoName(prompt, { name: 'Generated' }, true)).name).toBe('Generated')
    }
  })

  it('seeds a hand-off without a usable title as before and names it from the clamped prompt', async () => {
    const prompts = [
      handOff({ sourceTitle: null, capturedText: 'x'.repeat(20_000) }),
      handOff({}, true),
      handOff({ sourceTitle: 'Claude Chat' }),
      handOff({ sourceTitle: null, capturedText: 'Session: injected' })
    ]
    for (const prompt of prompts) {
      expect((await autoName(prompt)).name).toBe(conversationNameSeed(prompt.slice(0, 4000)))
      const generated = await autoName(prompt, { name: 'Generated' }, true)
      expect(generated).toMatchObject({ name: 'Generated', generatedFrom: [prompt.slice(0, 4000)] })
    }
  })

  it('seeds any other first message from its own words', async () => {
    expect((await autoName('Plan the release')).name).toBe('Plan the release')
    const lookalike = handOff({ sourceTitle: 'Not a hand-off' }).replace('\n', '\nextra\n')
    expect((await autoName(lookalike)).name).toMatch(/^Continue work from the prior/)
  })

  it('keeps the seed when regeneration overtakes automatic preparation', async () => {
    const submitted = 'Plan the release'
    const firstPrompt = firstStructuredAgentSessionPrompt([
      {
        itemId: 'u1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: submitted }] }
      }
    ])
    let record = agentSessionRecordFixture({ sessionId: SESSION })
    let beginRead: (() => void) | undefined
    let finishRead: ((prompt: typeof firstPrompt) => void) | undefined
    const reading = new Promise<void>((resolve) => (beginRead = resolve))
    const prompt = new Promise<typeof firstPrompt>((resolve) => (finishRead = resolve))
    const generatedFrom: string[] = []
    const naming = createStructuredChatNamingHandler({
      getStore: () => ({
        getRecord: (id) => (id === SESSION ? record : null),
        compareAndSetConversationName: async (id, name, expected) => {
          if (id !== SESSION || (record.conversationName ?? null) !== expected) {
            return null
          }
          record = { ...record, conversationName: name ?? undefined }
          return record
        },
        setUserConversationName: async () => {
          throw new Error('not renamed by the user here')
        }
      }),
      getSettings: () => ({}),
      readFirstPrompt: async () => {
        beginRead?.()
        return prompt
      },
      readJournalFirstPrompt: async () => firstPrompt,
      workerTaskTitle: () => null,
      generate: async (_record, text) => {
        generatedFrom.push(text)
        return null
      },
      onNamed: () => {},
      logger: createStructuredAgentSessionLogger(),
      wait: async () => {}
    })
    naming(
      {
        sessionId: SESSION,
        workspaceId: 'workspace-1',
        agent: 'claude',
        status: 'working',
        latestPrompt: submitted,
        updatedAt: 1
      },
      { replay: false, firstInputSubmissionKey: 'submission-1' }
    )
    await reading
    naming.regenerate(SESSION)
    finishRead?.(firstPrompt)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(record.conversationName).toBe(submitted)
    expect(generatedFrom).toEqual([submitted])
  })

  it('seeds a hand-off whose source chat was itself named with the opening seed', async () => {
    // Chaining hand-offs: the source chat's stored title is the seed, not a real name. A next-message
    // hand-off opens differently, so inheriting that title would leak the earlier boilerplate.
    const seed = conversationNameSeed(
      'Continue work from the prior Orca session using the context below.'
    )!
    const prompt = handOff({ sourceTitle: seed }, true)
    expect((await autoName(prompt)).name).toBe(conversationNameSeed(prompt.slice(0, 4000)))
    expect((await autoName(prompt)).name).not.toBe(seed)
  })

  it('keeps automatic generation for a configured conversation-name recipe', async () => {
    expect(
      await autoName('Plan the release', { name: 'Generated' }, false, {
        sourceControlAi: {
          enabled: true,
          actions: { conversationName: { commandInputTemplate: 'Name: {firstPrompt}' } },
          agentId: 'claude',
          selectedModelByAgent: {},
          selectedThinkingByModel: {},
          customAgentCommand: '',
          instructionsByOperation: {}
        }
      })
    ).toMatchObject({ name: 'Generated', generatedFrom: ['Plan the release'] })
  })

  it('keeps the default recipe default when its agent or arguments are reset', async () => {
    for (const recipe of [{ agentId: null }, { agentArgs: '' }]) {
      expect(
        await autoName('Plan the release', { name: 'Generated' }, false, {
          sourceControlAi: {
            enabled: true,
            actions: { conversationName: recipe },
            agentId: null,
            selectedModelByAgent: {},
            selectedThinkingByModel: {},
            customAgentCommand: '',
            instructionsByOperation: {}
          }
        })
      ).toMatchObject({ name: 'Plan the release', generatedFrom: [] })
    }
  })

  it('keeps automatic generation for a model-only naming recipe', async () => {
    expect(
      await autoName('Plan the release', { name: 'Generated' }, false, {
        sourceControlAi: {
          enabled: true,
          agentId: null,
          selectedModelByAgent: {},
          selectedThinkingByModel: {},
          modelOverridesByOperation: {
            conversationName: { selectedModelByAgent: { claude: 'haiku' } }
          },
          customAgentCommand: '',
          instructionsByOperation: {}
        }
      })
    ).toMatchObject({ name: 'Generated', generatedFrom: ['Plan the release'] })
  })

  it('seeds a released Home Chat from its first prompt while keeping a custom user rename', async () => {
    const firstPrompt = firstStructuredAgentSessionPrompt([
      {
        itemId: 'u1',
        revision: 1,
        sequence: 1,
        observedAt: 1,
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Investigate checkout webhook retries' }]
        }
      }
    ])
    let record = agentSessionRecordFixture({
      sessionId: SESSION,
      conversationName: 'Home',
      conversationNameSource: 'user'
    })
    const naming = createStructuredChatNamingHandler({
      getStore: () => ({
        getRecord: (id) => (id === SESSION ? record : null),
        compareAndSetConversationName: async (id, name, expected) => {
          if (id !== SESSION || (record.conversationName ?? null) !== expected) {
            return null
          }
          record = { ...record, conversationName: name ?? undefined }
          return record
        },
        setUserConversationName: async (id, name, write) => {
          if (id === SESSION && write === 'release' && record.conversationName === name) {
            const { conversationName: _n, conversationNameSource: _s, ...rest } = record
            record = rest
            return { record, applied: true, changed: true }
          }
          return { record, applied: false, changed: false }
        }
      }),
      getSettings: () => ({}),
      readFirstPrompt: async () => firstPrompt,
      readJournalFirstPrompt: async () => firstPrompt,
      workerTaskTitle: () => null,
      generate: async () => null,
      onNamed: () => {},
      logger: createStructuredAgentSessionLogger(),
      wait: async () => {}
    })

    await naming.setUserName(SESSION, 'Home', 'release')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(record.conversationName).toBe('Investigate checkout webhook retries')

    record = {
      ...record,
      conversationName: 'Custom Checkout Notes',
      conversationNameSource: 'user'
    }
    await naming.setUserName(SESSION, 'Home', 'release')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(record.conversationName).toBe('Custom Checkout Notes')
  })
})
