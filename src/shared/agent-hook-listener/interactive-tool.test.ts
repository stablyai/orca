import { describe, expect, it } from 'vitest'
import { deriveInteractivePrompt, summarizeApprovalInput } from './interactive-tool'

describe('summarizeApprovalInput', () => {
  it('extracts Codex cmd inputs for PermissionRequest approval summaries', () => {
    expect(summarizeApprovalInput({ cmd: 'npm test', workdir: '/repo' })).toBe('npm test')

    const prompt = deriveInteractivePrompt(
      'exec_command',
      { cmd: 'npm test', workdir: '/repo' },
      'PermissionRequest'
    )
    expect(JSON.parse(prompt ?? '')).toEqual({
      approval: { tool: 'exec_command', summary: 'npm test' }
    })
  })

  it('extracts camelCase filePath and skips empty higher-priority string fields', () => {
    expect(summarizeApprovalInput({ filePath: '/repo/src/app.ts' })).toBe('/repo/src/app.ts')
    expect(summarizeApprovalInput({ command: '', cmd: 'git status' })).toBe('git status')
  })

  it('preserves command priority and JSON fallback for unrecognized shapes', () => {
    expect(summarizeApprovalInput({ command: 'pnpm test', cmd: 'ignored' })).toBe('pnpm test')
    expect(summarizeApprovalInput({ foo: 'bar' })).toBe('{"foo":"bar"}')
  })
})
