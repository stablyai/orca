import { describe, expect, it } from 'vitest'
import { extractCopilotToolFields } from './copilot-tool-fields'

describe('extractCopilotToolFields', () => {
  it('parses JSON-encoded toolArgs strings before deriving tool input previews', () => {
    const snapshot = extractCopilotToolFields('PreToolUse', {
      toolName: 'bash',
      toolArgs: JSON.stringify({ command: 'npm test' })
    })

    expect(snapshot).toMatchObject({
      toolName: 'bash',
      toolInput: 'npm test',
      hasToolUpdate: true,
      hasToolInputField: true
    })
  })

  it('extracts ask_user question from JSON-encoded toolArgs for status messages', () => {
    const snapshot = extractCopilotToolFields('PreToolUse', {
      toolName: 'ask_user',
      toolArgs: JSON.stringify({ question: 'Proceed with deploy?' })
    })

    expect(snapshot).toMatchObject({
      toolName: 'ask_user',
      toolInput: 'Proceed with deploy?',
      lastAssistantMessage: 'Proceed with deploy?'
    })
  })

  it('parses JSON-encoded arguments and avoids raw JSON for unknown tools', () => {
    const known = extractCopilotToolFields('PreToolUse', {
      toolName: 'view',
      arguments: JSON.stringify({ path: 'src/index.ts' })
    })
    expect(known.toolInput).toBe('src/index.ts')

    const unknown = extractCopilotToolFields('PreToolUse', {
      toolName: 'custom_mcp_tool',
      toolArgs: JSON.stringify({ secret: 'value' })
    })
    expect(unknown.toolInput).toBeUndefined()
    expect(unknown.hasToolInputField).toBe(true)
  })

  it('preserves object and plain non-JSON string toolArgs values', () => {
    const objectArgs = extractCopilotToolFields('PreToolUse', {
      toolName: 'bash',
      toolArgs: { command: 'git diff' }
    })
    expect(objectArgs.toolInput).toBe('git diff')

    const plainArgs = extractCopilotToolFields('PreToolUse', {
      toolName: 'bash',
      toolArgs: 'git status'
    })
    expect(plainArgs.toolInput).toBe('git status')
  })
})
