import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import {
  ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY,
  ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY,
  ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE,
  SOURCE_CONTROL_RUNTIME_CAPABILITIES
} from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'
import {
  generateRuntimeCommitMessage,
  generateRuntimePullRequestFields
} from './runtime-git-generation-client'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  hostCapabilities: new Set<string>()
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))
vi.mock('../../rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: vi.fn(async (_environmentId: string, capability: string) =>
    mocks.hostCapabilities.has(capability)
  )
}))

const REMOTE = { kind: 'environment' as const, environmentId: 'env-1' }
const PR_INPUT = { base: 'main', title: '', body: '', draft: false }

function antigravitySettings(
  overrides?: Partial<ReturnType<typeof getDefaultSourceControlAiSettings>>
) {
  return {
    ...getDefaultSourceControlAiSettings(),
    agentId: 'antigravity' as const,
    ...overrides
  }
}

describe('Antigravity remote generation compatibility', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.hostCapabilities.clear()
    mocks.rpc.mockResolvedValue({ success: true, message: 'feat: test' })
  })

  it('rejects a v1.4.286 host advertising only git.antigravity-configured-model.v1 for default and explicit models', async () => {
    mocks.hostCapabilities.add(ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY)

    const defaultModel = await generateRuntimeCommitMessage({
      target: REMOTE,
      worktreeId: 'repo::/w',
      worktreePath: '/w',
      prefs: { sourceControlAi: antigravitySettings() }
    })
    expect(defaultModel).toEqual({
      success: false,
      error: ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
    })

    const explicitModelSettings = await generateRuntimeCommitMessage({
      target: REMOTE,
      worktreeId: 'repo::/w',
      worktreePath: '/w',
      prefs: {
        sourceControlAi: antigravitySettings({
          selectedModelByAgent: { antigravity: 'gemini-3-pro' }
        })
      }
    })
    expect(explicitModelSettings).toEqual({
      success: false,
      error: ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
    })

    const explicitResolvedOverride = await generateRuntimeCommitMessage(
      {
        target: REMOTE,
        worktreeId: 'repo::/w',
        worktreePath: '/w',
        prefs: { sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: 'claude' } }
      },
      {
        sourceControlAiResolvedParams: {
          agentId: 'antigravity',
          model: 'gemini-3-pro',
          agentArgs: '--model gemini-3-pro',
          agentCommandOverride: 'agy --model gemini-3-pro'
        }
      }
    )
    expect(explicitResolvedOverride).toEqual({
      success: false,
      error: ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
    })

    const defaultTuiAntigravity = await generateRuntimeCommitMessage({
      target: REMOTE,
      worktreeId: 'repo::/w',
      worktreePath: '/w',
      prefs: {
        sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: null },
        defaultTuiAgent: 'antigravity'
      }
    })
    expect(defaultTuiAntigravity).toEqual({
      success: false,
      error: ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
    })

    const repoActionOverride = await generateRuntimePullRequestFields(
      {
        target: REMOTE,
        worktreeId: 'repo::/w',
        worktreePath: '/w',
        prefs: { sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: 'claude' } },
        repo: {
          sourceControlAi: {
            actionOverrides: {
              pullRequest: { agentId: 'antigravity', commandInputTemplate: 'Write PR' }
            }
          }
        }
      },
      PR_INPUT
    )
    expect(repoActionOverride).toEqual({
      success: false,
      error: ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
    })

    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('allows Antigravity default and explicit models on hosts advertising git.antigravity-headless-generation.v1', async () => {
    expect(SOURCE_CONTROL_RUNTIME_CAPABILITIES).toContain(
      ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY
    )
    expect(SOURCE_CONTROL_RUNTIME_CAPABILITIES).toContain(
      ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY
    )
    for (const capability of SOURCE_CONTROL_RUNTIME_CAPABILITIES) {
      mocks.hostCapabilities.add(capability)
    }

    const commitResult = await generateRuntimeCommitMessage({
      target: REMOTE,
      worktreeId: 'repo::/w',
      worktreePath: '/w',
      prefs: {
        sourceControlAi: antigravitySettings({
          selectedModelByAgent: { antigravity: 'gemini-3-pro' }
        })
      }
    })
    expect(commitResult).toEqual({ success: true, message: 'feat: test' })

    mocks.rpc.mockResolvedValueOnce({
      success: true,
      fields: { base: 'main', title: 'Title', body: 'Body', draft: false }
    })
    const prResult = await generateRuntimePullRequestFields(
      {
        target: REMOTE,
        worktreeId: 'repo::/w',
        worktreePath: '/w',
        prefs: { sourceControlAi: antigravitySettings() }
      },
      PR_INPUT,
      {
        sourceControlAiResolvedParams: { agentId: 'antigravity', model: 'gemini-3-pro' }
      }
    )
    expect(prResult).toEqual({
      success: true,
      fields: { base: 'main', title: 'Title', body: 'Body', draft: false }
    })
    expect(mocks.rpc).toHaveBeenCalledTimes(2)
  })

  it('does not block non-Antigravity agents on v1.4.286 hosts', async () => {
    mocks.hostCapabilities.add(ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY)

    const result = await generateRuntimeCommitMessage({
      target: REMOTE,
      worktreeId: 'repo::/w',
      worktreePath: '/w',
      prefs: { sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: 'claude' } }
    })

    expect(result).toEqual({ success: true, message: 'feat: test' })
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })
})
