import { describe, expect, it } from 'vitest'
import { deriveToolInputPreview } from './tool-input-preview'

describe('deriveToolInputPreview', () => {
  it('ignores tool names inherited from Object.prototype', () => {
    for (const toolName of ['toString', 'constructor', 'hasOwnProperty', '__proto__']) {
      expect(deriveToolInputPreview(toolName, { command: 'ls' })).toBeUndefined()
    }
    expect(deriveToolInputPreview('Bash', { command: 'ls' })).toBe('ls')
  })

  it('previews Codex apply_patch by the first file its patch edits', () => {
    expect(
      deriveToolInputPreview('apply_patch', {
        command:
          '*** Begin Patch\n*** Update File: src/app.ts\n@@\n-a\n+b\n*** Add File: src/new.ts\n+x\n*** End Patch\n'
      })
    ).toBe('src/app.ts')
  })

  it('previews Claude NotebookEdit by its notebook_path', () => {
    expect(
      deriveToolInputPreview('NotebookEdit', {
        notebook_path: '/repo/analysis.ipynb',
        cell_id: 'c1',
        new_source: 'print(1)'
      })
    ).toBe('/repo/analysis.ipynb')
  })

  it('previews Claude Agent and Qwen agent by the subagent description', () => {
    for (const toolName of ['Agent', 'Task', 'agent']) {
      expect(
        deriveToolInputPreview(toolName, {
          description: 'Explore auth flow',
          prompt: 'Find where login tokens are refreshed',
          subagent_type: 'Explore'
        })
      ).toBe('Explore auth flow')
    }
  })

  it('previews AskUserQuestion by its questions[].question text', () => {
    expect(
      deriveToolInputPreview('AskUserQuestion', {
        questions: [
          {
            question: 'Which database should we use?',
            header: 'Database',
            options: [{ label: 'Postgres', description: 'Relational' }],
            multiSelect: false
          }
        ]
      })
    ).toBe('Which database should we use?')
    expect(
      deriveToolInputPreview('ask_user_question', {
        questions: [
          { id: 'env', question: 'Target env?', options: [] },
          { id: 'migrate', question: 'Run migrations?', options: [] }
        ]
      })
    ).toBe('Target env?, Run migrations?')
  })

  it('falls back to later keys when questions has no question text', () => {
    expect(
      deriveToolInputPreview('AskUserQuestion', {
        questions: [{ question: '   ' }, { header: 'No question' }],
        question: 'Fallback question?'
      })
    ).toBe('Fallback question?')
    expect(deriveToolInputPreview('AskUserQuestion', { questions: [] })).toBeUndefined()
  })

  it('previews skill tools by the skill name', () => {
    expect(deriveToolInputPreview('Skill', { skill: 'code-review', args: 'main' })).toBe(
      'code-review'
    )
    expect(deriveToolInputPreview('skill', { skill: 'code-review' })).toBe('code-review')
    expect(deriveToolInputPreview('activate_skill', { name: 'code-review' })).toBe('code-review')
  })
})
