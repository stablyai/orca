import { describe, expect, it } from 'vitest'
import type { CommitMessageDraftContext } from '#shared/source-control/ai/generation/commit-message-generation'
import type { CommitMessagePlan } from '#shared/source-control/ai/generation/commit-message-plan'
import { templateUsesSourceControlActionVariable } from '#shared/source-control/ai/recipes/source-control-ai-action-variables'
import type { ResolvedSourceControlAiGenerationParams } from '#shared/source-control/ai/source-control-ai-operation-resolution'
import { generateCommitMessage } from './source-control-text-generation-requests'

async function captureCommitPrompt(
  context: CommitMessageDraftContext,
  commandInputTemplate: string
): Promise<string> {
  let capturedPrompt = ''
  const params: ResolvedSourceControlAiGenerationParams = {
    agentId: 'codex',
    model: 'gpt-5.4-mini',
    commandInputTemplate
  }
  const result = await generateCommitMessage({
    context,
    params,
    target: {
      kind: 'remote',
      cwd: '/repo',
      missingBinaryLocation: 'remote host',
      execute: async (plan: CommitMessagePlan) => {
        capturedPrompt = plan.stdinPayload ?? plan.args.at(-1) ?? ''
        return { stdout: 'feat: add commit history', stderr: '', exitCode: 0, timedOut: false }
      }
    },
    spawnAgent: () => {
      throw new Error('remote targets never spawn locally')
    }
  })
  expect(result).toMatchObject({ success: true })
  return capturedPrompt
}

describe('generateCommitMessage {commitHistory} template rendering', () => {
  it('expands {commitHistory} without re-expanding placeholders or replacement tokens inside commit text', async () => {
    const untrustedHistory =
      'feat: support {stagedPatch} and {{basePrompt}} with $& $1 $$ $(echo pwned)'
    const prompt = await captureCommitPrompt(
      {
        branch: 'feat/test',
        stagedSummary: 'M src/a.ts',
        stagedPatch: 'SECRET_DIFF_CONTENT',
        commitHistory: untrustedHistory
      },
      'History:\n{commitHistory}\n\nBranch: {branch}'
    )

    expect(prompt).toBe(`History:\n${untrustedHistory}\n\nBranch: feat/test`)
  })

  it('expands {commitHistory} to empty string when an older host omits the field', async () => {
    const prompt = await captureCommitPrompt(
      {
        branch: 'main',
        stagedSummary: 'M src/a.ts',
        stagedPatch: 'diff --git a/src/a.ts b/src/a.ts'
      },
      'History:[{commitHistory}] Branch:{branch}'
    )

    expect(prompt).toBe('History:[] Branch:main')
  })

  it('detects single- and double-brace {commitHistory} placeholders without matching prefixes', () => {
    expect(
      templateUsesSourceControlActionVariable('{basePrompt}\n{commitHistory}', 'commitHistory')
    ).toBe(true)
    expect(templateUsesSourceControlActionVariable('{{ commitHistory }}', 'commitHistory')).toBe(
      true
    )
    expect(
      templateUsesSourceControlActionVariable('{basePrompt}\n{commitHistoryExtra}', 'commitHistory')
    ).toBe(false)
    expect(templateUsesSourceControlActionVariable(undefined, 'commitHistory')).toBe(false)
  })
})
