import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { getDefaultSourceControlAiSettings } from '../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { createPromptSuggestionFallbackController } from './prompt-suggestion-fallback-runtime'

function makeSummary(
  overrides: Partial<AgentSessionStatusSummary> = {}
): AgentSessionStatusSummary {
  return {
    sessionId: 'chat-1',
    workspaceId: 'ws-1',
    agent: 'antigravity',
    status: 'idle',
    turnOutcome: 'success',
    latestPrompt: 'Add unit tests for the uploader',
    lastAssistantMessage: 'I added tests for retries and timeouts in uploader.test.ts.',
    updatedAt: 1000,
    ...overrides
  }
}

describe('prompt suggestion fallback runtime', () => {
  it('never runs without opt-in or for native suggestion providers', async () => {
    const generateWithAdapter = vi.fn(async () => 'Run the full test suite')
    const generateWithTextAgent = vi.fn(async () => 'Run the full test suite')
    const publish = vi.fn()
    const settings: {
      nativeChatPromptSuggestions?: boolean
      nativeChatPromptSuggestionsFallback?: boolean
    } = {}

    const controller = createPromptSuggestionFallbackController({
      getSettings: () => settings,
      getRecord: () => ({
        sessionId: 'chat-1',
        provider: 'antigravity',
        accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' }
      }),
      isBotHome: () => false,
      isWanted: () => true,
      publish,
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveTarget: async () => ({ kind: 'local', cwd: '/repo' }),
      generateWithAdapter,
      generateWithTextAgent
    })

    await controller.observeStatus(makeSummary())
    expect(generateWithAdapter).not.toHaveBeenCalled()
    expect(generateWithTextAgent).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()

    settings.nativeChatPromptSuggestionsFallback = true
    await controller.observeStatus(makeSummary({ agent: 'claude' }))
    await controller.observeStatus(makeSummary({ agent: 'codex' }))
    expect(generateWithAdapter).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
  })

  it('publishes once per settled turn for opted-in Antigravity sessions with interested readers', async () => {
    const generateWithAdapter = vi.fn(async () => 'Suggestion: "Check typecheck next"')
    const publish = vi.fn()
    let wanted = false

    const controller = createPromptSuggestionFallbackController({
      getSettings: () => ({
        nativeChatPromptSuggestions: true,
        nativeChatPromptSuggestionsFallback: true
      }),
      getRecord: () => ({
        sessionId: 'chat-1',
        provider: 'antigravity',
        accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' }
      }),
      isBotHome: () => false,
      isWanted: () => wanted,
      publish,
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveTarget: async () => ({ kind: 'local', cwd: '/repo' }),
      generateWithAdapter,
      generateWithTextAgent: vi.fn(async () => null)
    })

    await controller.observeStatus(makeSummary())
    expect(generateWithAdapter).not.toHaveBeenCalled()

    wanted = true
    await controller.observeStatus(makeSummary())
    expect(generateWithAdapter).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith(
      'chat-1',
      expect.objectContaining({ text: 'Check typecheck next' })
    )

    // Unrelated status updates on the same turn do not re-generate.
    await controller.observeStatus(makeSummary({ updatedAt: 2000 }))
    expect(generateWithAdapter).toHaveBeenCalledTimes(1)
  })

  it('discards stale generation results if a new user turn starts while generating', async () => {
    const deferred: { resolve: ((value: string | null) => void) | null } = { resolve: null }
    const publish = vi.fn()
    let controller!: ReturnType<typeof createPromptSuggestionFallbackController>

    controller = createPromptSuggestionFallbackController({
      getSettings: () => ({
        nativeChatPromptSuggestionsFallback: true
      }),
      getRecord: () => ({
        sessionId: 'chat-1',
        provider: 'antigravity',
        accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' }
      }),
      isBotHome: () => false,
      isWanted: () => true,
      publish,
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveTarget: async () => ({ kind: 'local', cwd: '/repo' }),
      generateWithAdapter: () =>
        new Promise<string | null>((resolve) => {
          deferred.resolve = resolve
        }),
      generateWithTextAgent: vi.fn(async () => null)
    })

    const pending = controller.observeStatus(makeSummary())
    await vi.waitFor(() => expect(deferred.resolve).not.toBeNull())
    await controller.observeStatus(makeSummary({ status: 'working' }))
    deferred.resolve?.('Stale suggestion')
    await pending

    expect(publish).not.toHaveBeenCalled()
  })

  it('regenerates on repeated identical turns while suppressing duplicate idle projections after a null result', async () => {
    const generateWithAdapter = vi.fn(async () => null)
    const publish = vi.fn()
    const controller = createPromptSuggestionFallbackController({
      getSettings: () => ({
        nativeChatPromptSuggestionsFallback: true
      }),
      getRecord: () => ({
        sessionId: 'chat-1',
        provider: 'antigravity',
        accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' }
      }),
      isBotHome: () => false,
      isWanted: () => true,
      publish,
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveTarget: async () => ({ kind: 'local', cwd: '/repo' }),
      generateWithAdapter,
      generateWithTextAgent: vi.fn(async () => null)
    })

    await controller.observeStatus(makeSummary())
    await controller.observeStatus(makeSummary({ updatedAt: 2000 }))
    expect(generateWithAdapter).toHaveBeenCalledTimes(1)

    await controller.observeStatus(makeSummary({ status: 'working' }))
    await controller.observeStatus(makeSummary({ updatedAt: 3000 }))
    expect(generateWithAdapter).toHaveBeenCalledTimes(2)
    expect(publish).not.toHaveBeenCalled()
  })

  it('samples a turn that finished while hidden as soon as a reader subscribes', async () => {
    const publish = vi.fn()
    let wanted = false
    const generateWithAdapter = vi.fn(async () => 'Check the failing test logs')
    const controller = createPromptSuggestionFallbackController({
      getSettings: () => ({
        nativeChatPromptSuggestions: true,
        nativeChatPromptSuggestionsFallback: true
      }),
      getRecord: () => ({
        sessionId: 'chat-1',
        provider: 'antigravity',
        accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' }
      }),
      isWanted: () => wanted,
      publish,
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveTarget: async () => ({ kind: 'local', cwd: '/repo' }),
      generateWithAdapter,
      generateWithTextAgent: vi.fn(async () => null)
    })

    await controller.observeStatus(makeSummary())
    expect(generateWithAdapter).not.toHaveBeenCalled()

    wanted = true
    controller.interestChanged('chat-1', true)
    await vi.waitFor(() =>
      expect(publish).toHaveBeenCalledWith(
        'chat-1',
        expect.objectContaining({ text: 'Check the failing test logs' })
      )
    )
    expect(generateWithAdapter).toHaveBeenCalledTimes(1)
  })

  it('retries an interrupted generation when a reader leaves mid-flight and returns', async () => {
    const publish = vi.fn()
    let wanted = true
    const firstDeferred: { resolve: ((value: string | null) => void) | null } = { resolve: null }
    let attempt = 0
    const generateWithAdapter = vi.fn(() => {
      attempt += 1
      if (attempt === 1) {
        return new Promise<string | null>((resolve) => {
          firstDeferred.resolve = resolve
        })
      }
      return Promise.resolve('Re-run the smoke tests')
    })

    const controller = createPromptSuggestionFallbackController({
      getSettings: () => ({
        nativeChatPromptSuggestions: true,
        nativeChatPromptSuggestionsFallback: true
      }),
      getRecord: () => ({
        sessionId: 'chat-1',
        provider: 'antigravity',
        accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' }
      }),
      isWanted: () => wanted,
      publish,
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveTarget: async () => ({ kind: 'local', cwd: '/repo' }),
      generateWithAdapter,
      generateWithTextAgent: vi.fn(async () => null)
    })

    const pending = controller.observeStatus(makeSummary())
    await vi.waitFor(() => expect(firstDeferred.resolve).not.toBeNull())
    wanted = false
    controller.interestChanged('chat-1', false)
    firstDeferred.resolve?.('Interrupted suggestion')
    await pending
    expect(publish).not.toHaveBeenCalled()

    wanted = true
    controller.interestChanged('chat-1', true)
    await vi.waitFor(() =>
      expect(publish).toHaveBeenCalledWith(
        'chat-1',
        expect.objectContaining({ text: 'Re-run the smoke tests' })
      )
    )
    expect(generateWithAdapter).toHaveBeenCalledTimes(2)
  })

  it('routes through generateWithTextAgent when a promptSuggestion model override is configured', async () => {
    const generateWithAdapter = vi.fn(async () => 'Adapter suggestion')
    const generateWithTextAgent = vi.fn(async () => 'Override model suggestion')
    const publish = vi.fn()

    const controller = createPromptSuggestionFallbackController({
      getSettings: () => ({
        nativeChatPromptSuggestions: true,
        nativeChatPromptSuggestionsFallback: true,
        sourceControlAi: {
          ...getDefaultSourceControlAiSettings(),
          agentId: 'claude',
          modelOverridesByOperation: {
            promptSuggestion: { selectedModelByAgent: { claude: 'haiku' } }
          }
        }
      }),
      getRecord: () => ({
        sessionId: 'chat-1',
        provider: 'antigravity',
        accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' }
      }),
      isWanted: () => true,
      publish,
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveTarget: async () => ({ kind: 'local', cwd: '/repo' }),
      generateWithAdapter,
      generateWithTextAgent
    })

    await controller.observeStatus(makeSummary())
    expect(generateWithAdapter).not.toHaveBeenCalled()
    expect(generateWithTextAgent).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith(
      'chat-1',
      expect.objectContaining({ text: 'Override model suggestion' })
    )
  })

  it('clears a previously published fallback suggestion after fallback is turned off', async () => {
    const publish = vi.fn()
    const settings = {
      nativeChatPromptSuggestions: true,
      nativeChatPromptSuggestionsFallback: true
    }
    const controller = createPromptSuggestionFallbackController({
      getSettings: () => settings,
      getRecord: () => ({
        sessionId: 'chat-1',
        provider: 'antigravity',
        accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' }
      }),
      isWanted: () => true,
      publish,
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveTarget: async () => ({ kind: 'local', cwd: '/repo' }),
      generateWithAdapter: vi.fn(async () => 'Check coverage'),
      generateWithTextAgent: vi.fn(async () => null)
    })

    await controller.observeStatus(makeSummary())
    expect(publish).toHaveBeenCalledWith(
      'chat-1',
      expect.objectContaining({ text: 'Check coverage' })
    )

    settings.nativeChatPromptSuggestionsFallback = false
    controller.settingsChanged()
    expect(publish).toHaveBeenLastCalledWith('chat-1', null)
  })

  it('ignores stale fallback results after the session switches provider mid-flight', async () => {
    const deferred: { resolve: ((value: string | null) => void) | null } = { resolve: null }
    const publish = vi.fn()
    let provider: 'antigravity' | 'claude' = 'antigravity'

    const controller = createPromptSuggestionFallbackController({
      getSettings: () => ({
        nativeChatPromptSuggestions: true,
        nativeChatPromptSuggestionsFallback: true
      }),
      getRecord: () => ({
        sessionId: 'chat-1',
        provider,
        accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' }
      }),
      isWanted: () => true,
      publish,
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveTarget: async () => ({ kind: 'local', cwd: '/repo' }),
      generateWithAdapter: () =>
        new Promise<string | null>((resolve) => {
          deferred.resolve = resolve
        }),
      generateWithTextAgent: vi.fn(async () => null)
    })

    const pending = controller.observeStatus(makeSummary())
    await vi.waitFor(() => expect(deferred.resolve).not.toBeNull())
    provider = 'claude'
    deferred.resolve?.('Old provider suggestion')
    await pending

    expect(publish).not.toHaveBeenCalled()
  })

  it('does not start a duplicate request when a reader leaves and returns before the first settles', async () => {
    const publish = vi.fn()
    let wanted = true
    const firstDeferred: { resolve: ((value: string | null) => void) | null } = { resolve: null }
    let calls = 0
    const generateWithAdapter = vi.fn(() => {
      calls += 1
      if (calls === 1) {
        return new Promise<string | null>((resolve) => {
          firstDeferred.resolve = resolve
        })
      }
      return Promise.resolve('Fresh retry after settle')
    })

    const controller = createPromptSuggestionFallbackController({
      getSettings: () => ({
        nativeChatPromptSuggestions: true,
        nativeChatPromptSuggestionsFallback: true
      }),
      getRecord: () => ({
        sessionId: 'chat-1',
        provider: 'antigravity',
        accountHome: { variable: 'GEMINI_HOME', path: '/home/me/.gemini' }
      }),
      isWanted: () => wanted,
      publish,
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveTarget: async () => ({ kind: 'local', cwd: '/repo' }),
      generateWithAdapter,
      generateWithTextAgent: vi.fn(async () => null)
    })

    const pending = controller.observeStatus(makeSummary())
    await vi.waitFor(() => expect(firstDeferred.resolve).not.toBeNull())
    wanted = false
    controller.interestChanged('chat-1', false)
    wanted = true
    controller.interestChanged('chat-1', true)
    expect(generateWithAdapter).toHaveBeenCalledTimes(1)

    firstDeferred.resolve?.('Interrupted suggestion')
    await pending
    await vi.waitFor(() =>
      expect(publish).toHaveBeenCalledWith(
        'chat-1',
        expect.objectContaining({ text: 'Fresh retry after settle' })
      )
    )
    expect(generateWithAdapter).toHaveBeenCalledTimes(2)
  })
})
