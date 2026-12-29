import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  canGenerateChatName,
  keepsAutomaticGeneration
} from './structured-chat-automatic-generation'

const location = {
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  wslDistro: null,
  workspaceKind: 'folder' as const,
  workspaceId: 'workspace'
}

describe('automatic title refinement with default settings', () => {
  it.each(['codex', 'claude', 'grok'])('allows %s to refine a provider title', (provider) => {
    const record = { provider, location }
    expect(keepsAutomaticGeneration({}, record)).toBe(false)
    expect(canGenerateChatName({}, record)).toBe(true)
  })

  it.each(['gemini', 'copilot', 'antigravity'])(
    'respects naming restrictions for %s',
    (provider) => {
      expect(canGenerateChatName({}, { provider, location })).toBe(false)
    }
  )
})
