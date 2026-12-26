import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { resolveSourceControlAiForOperation } from '#shared/source-control/ai/source-control-ai-operation-resolution'
import { getDefaultSourceControlAiSettings } from '#shared/source-control/ai/settings/source-control-ai-settings'
import { planCommitMessageGeneration } from '#shared/source-control/ai/generation/commit-message-plan'
import { stageLocalPromptFiles, prepareWslPrompt } from './source-control-prompt-files'

it('requires an explicit Polytoken text provider before forwarding staged changes', () => {
  const sourceControlAi = getDefaultSourceControlAiSettings()
  const resolve = (opts?: { defaultTuiAgent?: 'polytoken' | 'codex'; workspaceAgent?: string }) =>
    resolveSourceControlAiForOperation({
      operation: 'commitMessage',
      workspaceAgent: opts?.workspaceAgent,
      settings: { defaultTuiAgent: opts?.defaultTuiAgent ?? 'polytoken', sourceControlAi }
    })
  expect(resolve().ok).toBe(false)
  expect(resolve({ workspaceAgent: 'polytoken' }).ok).toBe(false)
  expect(resolve({ workspaceAgent: 'claude' }).ok).toBe(false)
  expect(resolve({ defaultTuiAgent: 'codex', workspaceAgent: 'polytoken' })).toMatchObject({
    ok: true,
    value: { params: { agentId: 'codex' } }
  })
  sourceControlAi.agentId = 'polytoken'
  expect(resolve({ workspaceAgent: 'polytoken' })).toMatchObject({
    ok: true,
    value: { params: { agentId: 'polytoken' } }
  })
})

it('pins a task-local Polytoken facet instead of letting a recipe grant tools', () => {
  const result = planCommitMessageGeneration(
    {
      agentId: 'polytoken',
      model: 'default',
      agentCommandOverride:
        'env -- polytoken --working-dir /workspace --facet execute --facets-dir /tmp/user',
      agentArgs: '--facet execute --facets-dir=/tmp/user'
    },
    'untrusted diff'
  )
  if (!result.ok) {
    throw new Error(result.error)
  }
  let directory = ''
  try {
    const local = stageLocalPromptFiles(result.plan, (path) => {
      directory = path
    })
    expect(local.args).toEqual([
      '--',
      'polytoken',
      '--working-dir',
      directory,
      'exec',
      '--facet',
      'orca-text',
      '--facets-dir',
      directory
    ])
    expect(readFileSync(join(directory, 'orca-text.md'), 'utf8')).toContain('tools: []')
    const wsl = prepareWslPrompt(result.plan, 'Ubuntu')
    expect(wsl.plan.args[3]).toBe(wsl.plan.args.at(-1))
    expect(wsl.plan.args.at(-1)).toMatch(/^\/tmp\/orca-generation-[\w-]+$/)
  } finally {
    if (directory) {
      rmSync(directory, { recursive: true, force: true })
    }
  }
})
