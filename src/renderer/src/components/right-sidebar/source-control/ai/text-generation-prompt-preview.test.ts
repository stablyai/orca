import { describe, expect, it } from 'vitest'
import { renderSourceControlActionCommandTemplate } from '#shared/source-control/ai/recipes/source-control-ai-actions'
import { missingWorkContextFailureCode } from '#shared/source-control/ai/recipes/source-control-ai-template-work-context'
import { buildBasePromptPreview } from './text-generation-prompt-preview'

describe('buildBasePromptPreview', () => {
  it('emits live template placeholders instead of synthetic example fixtures', () => {
    const commitPreview = buildBasePromptPreview('commitMessage')
    expect(commitPreview).toContain('{branch}')
    expect(commitPreview).toContain('{stagedFiles}')
    expect(commitPreview).toContain('{stagedPatch}')
    expect(commitPreview).not.toMatch(/feature\/example|src\/example\.ts|addSourceControlAiPreview/)

    const prPreview = buildBasePromptPreview('pullRequest')
    for (const placeholder of [
      '{branch}',
      '{baseBranch}',
      '{currentTitle}',
      '{currentBody}',
      '{commitSummary}',
      '{changedFiles}',
      '{patch}'
    ]) {
      expect(prPreview).toContain(placeholder)
    }
    expect(prPreview).not.toMatch(
      /feature\/example|src\/example\.ts|addSourceControlAiPreview|Draft title|Draft description/
    )

    const branchPreview = buildBasePromptPreview('branchName')
    expect(branchPreview).toContain('{firstPrompt}')
    expect(branchPreview).toContain('{assistantMessage}')
    expect(branchPreview).not.toMatch(/Add source-control AI prompt previews|I will update/)
  })

  it('preserves real staged context after copying and editing the commit preview', () => {
    const customized = buildBasePromptPreview('commitMessage').replace(
      '- First line: imperative mood, <= 72 chars, no trailing period.',
      '- Use Conventional Commits.'
    )

    expect(missingWorkContextFailureCode('commitMessage', customized)).toBeNull()

    const rendered = renderSourceControlActionCommandTemplate(customized, {
      branch: 'fix/login-timeout',
      stagedFiles: 'M src/login.ts',
      stagedPatch: 'diff --git a/src/login.ts b/src/login.ts\n+extendTimeout()'
    })
    expect(rendered).toContain('Use Conventional Commits.')
    expect(rendered).toContain('fix/login-timeout')
    expect(rendered).toContain('M src/login.ts')
    expect(rendered).toContain('+extendTimeout()')
    expect(rendered).not.toContain('{stagedPatch}')
  })
})
