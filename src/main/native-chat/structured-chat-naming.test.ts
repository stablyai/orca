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

async function resetName(
  submitted: string,
  settings: ReturnType<StructuredChatNamingDeps['getSettings']> = {}
) {
  let record = agentSessionRecordFixture({
    sessionId: SESSION,
    conversationName: 'User title',
    conversationNameSource: 'user'
  })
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
        record = { ...record, conversationName: undefined, conversationNameSource: undefined }
        return { record, applied: true }
      }
    }),
    getSettings: () => settings,
    readFirstPrompt: async () => '',
    readJournalFirstPrompt: async () => submitted,
    workerTaskTitle: () => null,
    generate: async (_record, prompt) => {
      generatedFrom.push(prompt)
      return { name: 'Generated' }
    },
    onNamed: () => {},
    logger: createStructuredAgentSessionLogger(),
    wait: async () => {}
  })
  const result = await naming.setUserName(SESSION, '', 'release')
  await new Promise((resolve) => setTimeout(resolve, 0))
  return { name: result?.name, generatedFrom }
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

  it('seeds a reset name without calling the default recipe', async () => {
    expect(await resetName('Plan the release')).toEqual({
      name: 'Plan the release',
      generatedFrom: []
    })
  })

  it('keeps an explicit regeneration requested while reset is seeding', async () => {
    const submitted = 'Plan the release'
    let record = agentSessionRecordFixture({
      sessionId: SESSION,
      conversationName: 'User title',
      conversationNameSource: 'user'
    })
    const reads: ((prompt: string) => void)[] = []
    const generatedFrom: string[] = []
    let beganGenerating: (() => void) | undefined
    let finishGenerating: ((result: StructuredChatNameGeneration) => void) | undefined
    const generating = new Promise<void>((resolve) => (beganGenerating = resolve))
    const generation = new Promise<StructuredChatNameGeneration>(
      (resolve) => (finishGenerating = resolve)
    )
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
          record = { ...record, conversationName: undefined, conversationNameSource: undefined }
          return { record, applied: true }
        }
      }),
      getSettings: () => ({}),
      readFirstPrompt: async () => '',
      readJournalFirstPrompt: () => new Promise((resolve) => reads.push(resolve)),
      workerTaskTitle: () => null,
      generate: async (_record, prompt) => {
        generatedFrom.push(prompt)
        beganGenerating?.()
        return generation
      },
      onNamed: () => {},
      logger: createStructuredAgentSessionLogger(),
      wait: async () => {}
    })
    const reset = naming.setUserName(SESSION, '', 'release')
    await Promise.resolve()
    expect(naming.regenerate(SESSION)).toBe(true)
    reads[1]?.(submitted)
    await generating
    reads[0]?.(submitted)
    await reset
    finishGenerating?.({ name: 'Generated' })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect({ name: record.conversationName, generatedFrom }).toEqual({
      name: 'Generated',
      generatedFrom: [submitted]
    })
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
})

describe('automatic Claude own-title adoption', () => {
  function setupOwnTitle(options: {
    provider?: 'claude' | 'codex' | 'antigravity'
    firstPrompt: string
    ownTitle: () => Promise<string | null>
    settings?: ReturnType<StructuredChatNamingDeps['getSettings']>
  }) {
    let currentPrompt = options.firstPrompt
    let lastStatus: 'working' | 'idle' | undefined
    let record = agentSessionRecordFixture({
      sessionId: SESSION,
      provider: options.provider ?? 'claude'
    })
    let ownTitleCalls = 0
    const generatedFrom: string[] = []
    const naming = createStructuredChatNamingHandler({
      getStore: () => ({
        getRecord: (id) => (id === SESSION ? record : null),
        compareAndSetConversationName: async (id, name, expected, expectedContextId = null) => {
          const currentContext = record.providerContextBoundary?.operationId ?? null
          if (
            id !== SESSION ||
            record.conversationNameSource === 'user' ||
            (record.conversationName ?? null) !== expected ||
            currentContext !== expectedContextId
          ) {
            return null
          }
          record = { ...record, conversationName: name ?? undefined }
          return record
        },
        setUserConversationName: async (_id, name, write) => {
          record =
            write === 'release'
              ? { ...record, conversationName: undefined, conversationNameSource: undefined }
              : { ...record, conversationName: name, conversationNameSource: 'user' }
          return { record, applied: true }
        }
      }),
      getSettings: () => options.settings ?? {},
      readFirstPrompt: async () => currentPrompt,
      readJournalFirstPrompt: async () => currentPrompt,
      workerTaskTitle: () => null,
      ownTitle: async () => {
        ownTitleCalls += 1
        return options.ownTitle()
      },
      generate: async (_record, prompt) => {
        generatedFrom.push(prompt)
        return { name: 'Generated' }
      },
      onNamed: () => {},
      logger: createStructuredAgentSessionLogger(),
      wait: async () => {}
    })
    const emit = async (status: 'working' | 'idle', replay = false) => {
      const previousStatus = lastStatus
      if (!replay) {
        lastStatus = status
      }
      naming(
        {
          sessionId: SESSION,
          workspaceId: 'workspace-1',
          agent: record.provider,
          status,
          latestPrompt: currentPrompt,
          updatedAt: 1
        },
        { replay, firstInputSubmissionKey: 'submission-1', previousStatus }
      )
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    return {
      naming,
      emit,
      getRecord: () => record,
      setRecord: (next: typeof record) => {
        record = next
      },
      setPrompt: (prompt: string) => {
        currentPrompt = prompt
      },
      getOwnTitleCalls: () => ownTitleCalls,
      generatedFrom
    }
  }

  it('adopts Claude own title on non-replay turn end and stops reading after adoption', async () => {
    let availableTitle: string | null = null
    const rig = setupOwnTitle({
      firstPrompt: 'hi',
      ownTitle: async () => availableTitle
    })
    await rig.emit('working')
    expect(rig.getRecord().conversationName).toBe('hi')
    expect(rig.generatedFrom).toEqual([])

    await rig.emit('idle', true)
    expect(rig.getOwnTitleCalls()).toBe(0)

    await rig.emit('idle')
    await rig.emit('idle')
    expect(rig.getRecord().conversationName).toBe('hi')
    expect(rig.getOwnTitleCalls()).toBe(1)

    availableTitle = 'Why the sky looks blue'
    await rig.emit('working')
    await rig.emit('idle')
    expect(rig.getRecord().conversationName).toBe('Why the sky looks blue')
    expect(rig.getOwnTitleCalls()).toBe(2)

    availableTitle = 'Later title should be ignored'
    await rig.emit('working')
    await rig.emit('idle')
    expect(rig.getRecord().conversationName).toBe('Why the sky looks blue')
    expect(rig.getOwnTitleCalls()).toBe(2)
  })

  it('never overwrites a user rename, hand-off title, regenerated name, or custom recipe', async () => {
    const userRenamed = setupOwnTitle({
      firstPrompt: 'Explain how TLS handshakes work in detail',
      ownTitle: async () => 'TLS Handshake Explained'
    })
    await userRenamed.emit('working')
    await userRenamed.naming.setUserName(SESSION, 'My Custom Title', 'rename')
    await userRenamed.emit('idle')
    expect(userRenamed.getRecord().conversationName).toBe('My Custom Title')
    expect(userRenamed.getOwnTitleCalls()).toBe(0)

    let resolveRace!: (title: string | null) => void
    const racing = setupOwnTitle({
      firstPrompt: 'Explain how TLS handshakes work in detail',
      ownTitle: () => new Promise<string | null>((resolve) => (resolveRace = resolve))
    })
    await racing.emit('working')
    const idlePromise = racing.emit('idle')
    await Promise.resolve()
    await racing.naming.setUserName(SESSION, 'Renamed Mid Flight', 'rename')
    resolveRace('TLS Handshake Explained')
    await idlePromise
    expect(racing.getRecord().conversationName).toBe('Renamed Mid Flight')

    const regenRig = setupOwnTitle({
      firstPrompt: 'Plan the release',
      ownTitle: async () => 'Should Not Overwrite Regen'
    })
    await regenRig.emit('working')
    expect(regenRig.naming.regenerate(SESSION)).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(regenRig.getRecord().conversationName).toBe('Generated')
    await regenRig.emit('idle')
    expect(regenRig.getRecord().conversationName).toBe('Generated')
    expect(regenRig.getOwnTitleCalls()).toBe(0)

    const handoffRig = setupOwnTitle({
      firstPrompt: handOff({ sourceTitle: 'Auth Redirect Fix' }),
      ownTitle: async () => 'Should Not Overwrite'
    })
    await handoffRig.emit('working')
    await handoffRig.emit('idle')
    expect(handoffRig.getRecord().conversationName).toBe('Auth Redirect Fix')
    expect(handoffRig.getOwnTitleCalls()).toBe(0)

    const customRecipe = setupOwnTitle({
      firstPrompt: 'Plan the release',
      ownTitle: async () => 'Should Not Run',
      settings: {
        sourceControlAi: {
          enabled: true,
          actions: { conversationName: { commandInputTemplate: 'Name: {firstPrompt}' } },
          agentId: 'claude',
          selectedModelByAgent: {},
          selectedThinkingByModel: {},
          customAgentCommand: '',
          instructionsByOperation: {}
        }
      }
    })
    await customRecipe.emit('working')
    await customRecipe.emit('idle')
    expect(customRecipe.getRecord().conversationName).toBe('Generated')
    expect(customRecipe.getOwnTitleCalls()).toBe(0)

    for (const provider of ['codex', 'antigravity'] as const) {
      const other = setupOwnTitle({
        provider,
        firstPrompt: 'Plan the release',
        ownTitle: async () => 'Should Not Run'
      })
      await other.emit('working')
      await other.emit('idle')
      expect(other.getRecord().conversationName).toBe('Plan the release')
      expect(other.getOwnTitleCalls()).toBe(0)
    }
  })

  it('keeps the post-/clear seed when Claude produces no title and rejects stale pre-clear reads', async () => {
    let resolvePreClear!: (title: string | null) => void
    let call = 0
    const rig = setupOwnTitle({
      firstPrompt: 'First conversation prompt about billing exports',
      ownTitle: () => {
        call += 1
        return call === 1
          ? new Promise<string | null>((resolve) => (resolvePreClear = resolve))
          : Promise.resolve(null)
      }
    })
    await rig.emit('working')
    const staleIdle = rig.emit('idle')
    await Promise.resolve()

    rig.setRecord({
      ...rig.getRecord(),
      conversationName: undefined,
      providerContextBoundary: { operationId: 'clear-1', afterFence: 1, clearedAt: 2 }
    })
    rig.setPrompt('Fresh prompt after clear')
    await rig.emit('working')
    expect(rig.getRecord().conversationName).toBe('Fresh prompt after clear')

    resolvePreClear('Old Pre-Clear Title')
    await staleIdle
    expect(rig.getRecord().conversationName).toBe('Fresh prompt after clear')

    await rig.emit('idle')
    expect(rig.getRecord().conversationName).toBe('Fresh prompt after clear')
  })

  it('coalesces overlapping turns into one serialized retry without concurrent ownTitle calls', async () => {
    const firstLookup = Promise.withResolvers<string | null>()
    let call = 0
    const rig = setupOwnTitle({
      firstPrompt: 'hi',
      ownTitle: () => {
        call += 1
        return call === 1 ? firstLookup.promise : Promise.resolve('Second Turn Title')
      }
    })
    await rig.emit('working')
    await rig.emit('idle')
    expect(rig.getOwnTitleCalls()).toBe(1)

    await rig.emit('working')
    await rig.emit('idle')
    expect(rig.getOwnTitleCalls()).toBe(1)

    firstLookup.resolve(null)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rig.getOwnTitleCalls()).toBe(2)
    expect(rig.getRecord().conversationName).toBe('Second Turn Title')
  })
})
