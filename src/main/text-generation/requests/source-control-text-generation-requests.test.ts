import { describe, expect, it } from 'vitest'
import { STAGED_DIFF_BYTE_BUDGET } from '#shared/source-control/ai/generation/commit-message-prompt'
import type { ResolvedSourceControlAiGenerationParams } from '#shared/source-control/ai/source-control-ai-operation-resolution'
import type { CommitMessageGenerationTarget } from '../source-control-text-generation-types'
import {
  generateBranchName,
  generateCommitMessage,
  generatePullRequestFields
} from './source-control-text-generation-requests'

const COMMIT_CONTEXT = {
  branch: 'fix/login-timeout',
  stagedSummary: 'M src/session/login-timeout.ts',
  stagedPatch:
    'diff --git a/src/session/login-timeout.ts b/src/session/login-timeout.ts\n+timeout()'
}

const PULL_REQUEST_CONTEXT = {
  branch: 'fix/login-timeout',
  base: 'main',
  branchChangedByPreparation: true,
  currentTitle: '',
  currentBody: '',
  currentDraft: false,
  commitSummary: 'f00dfee Extend login timeout',
  changeSummary: 'src/session/login-timeout.ts | 2 +-',
  patch: 'diff --git a/src/session/login-timeout.ts b/src/session/login-timeout.ts\n+timeout()'
}

const COPIED_LEGACY_PREVIEW_TEMPLATE = [
  'You are generating a single git commit message.',
  'Rules:',
  '- Follow the conventional commit rules',
  'Branch: feature/example',
  'Staged files:',
  'M src/example.ts',
  'Staged patch:',
  'diff --git a/src/example.ts b/src/example.ts',
  '+addSourceControlAiPreview()'
].join('\n')

function params(commandInputTemplate: string): ResolvedSourceControlAiGenerationParams {
  return {
    agentId: 'custom',
    model: '',
    customAgentCommand: 'agent',
    commandInputTemplate
  }
}

function recordingTarget(stdout: string): {
  target: CommitMessageGenerationTarget
  prompts: string[]
} {
  const prompts: string[] = []
  return {
    prompts,
    target: {
      kind: 'remote',
      cwd: '/repo',
      missingBinaryLocation: 'remote PATH',
      execute: async (plan) => {
        prompts.push(plan.stdinPayload ?? '')
        return { stdout, stderr: '', exitCode: 0, timedOut: false }
      }
    }
  }
}

const unusedSpawn = (): never => {
  throw new Error('remote targets never spawn locally')
}

describe('source-control text generation work-context guard', () => {
  it('refuses a commit-message template without staged context before launching an agent', async () => {
    const run = recordingTarget('feat: add source control AI preview')

    const result = await generateCommitMessage({
      context: COMMIT_CONTEXT,
      params: params(COPIED_LEGACY_PREVIEW_TEMPLATE),
      target: run.target,
      spawnAgent: unusedSpawn
    })

    expect(run.prompts).toHaveLength(0)
    expect(result).toMatchObject({
      success: false,
      errorCode: 'commandTemplateMissingCommitContext'
    })
  })

  it('forwards real staged changes and truncates oversized {stagedPatch} templates', async () => {
    const run = recordingTarget('fix: extend login timeout')
    const hugePatch = `diff --git a/src/big.ts b/src/big.ts\n+${'x'.repeat(STAGED_DIFF_BYTE_BUDGET + 5_000)}`

    const result = await generateCommitMessage({
      context: { ...COMMIT_CONTEXT, stagedPatch: hugePatch },
      params: params('Summarize this diff:\n{{ stagedPatch }}'),
      target: run.target,
      spawnAgent: unusedSpawn
    })

    expect(result).toMatchObject({ success: true, message: 'fix: extend login timeout' })
    expect(run.prompts).toHaveLength(1)
    expect(run.prompts[0]).toContain('diff --git a/src/big.ts b/src/big.ts')
    expect(run.prompts[0]).toContain('diff truncated')
    expect(run.prompts[0].length).toBeLessThan(STAGED_DIFF_BYTE_BUDGET + 200)
  })

  it('refuses a pull-request template without branch changes and preserves branchChangedByPreparation', async () => {
    const run = recordingTarget('{"base":"main","title":"t","body":"b","draft":false}')

    const result = await generatePullRequestFields({
      context: PULL_REQUEST_CONTEXT,
      params: params('Write a PR title and body for {baseBranch}.'),
      target: run.target,
      spawnAgent: unusedSpawn
    })

    expect(run.prompts).toHaveLength(0)
    expect(result).toMatchObject({
      success: false,
      errorCode: 'commandTemplateMissingPullRequestContext',
      branchChangedByPreparation: true
    })
  })

  it('refuses branch-name templates without {basePrompt} or {firstPrompt} and forwards {firstPrompt}', async () => {
    const blocked = recordingTarget('add-source-control-ai-preview')
    const refused = await generateBranchName({
      context: { firstPrompt: 'Extend the login timeout', assistantMessage: 'Checking timeout' },
      params: params('Name this: {assistantMessage}'),
      target: blocked.target,
      spawnAgent: unusedSpawn
    })

    expect(blocked.prompts).toHaveLength(0)
    expect(refused).toMatchObject({
      success: false,
      errorCode: 'commandTemplateMissingBranchContext'
    })

    const allowed = recordingTarget('extend-login-timeout')
    const accepted = await generateBranchName({
      context: { firstPrompt: 'Extend the login timeout' },
      params: params('Short kebab-case name:\n{firstPrompt}'),
      target: allowed.target,
      spawnAgent: unusedSpawn
    })

    expect(accepted).toMatchObject({ success: true, slug: 'extend-login-timeout' })
    expect(allowed.prompts).toEqual(['Short kebab-case name:\nExtend the login timeout'])
  })
})
