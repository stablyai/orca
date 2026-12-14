import { describe, expect, it } from 'vitest'
import { getDefaultSourceControlAiSettings } from '../../../shared/source-control/ai/settings/source-control-ai-settings'
import { resolveDraftGenerationParams } from './orchestration-chart-draft-request'

describe('resolveDraftGenerationParams', () => {
  it('refuses explicit custom commands and unsupported CLI agents without falling back', () => {
    const customResult = resolveDraftGenerationParams({ agentId: 'custom' }, {})
    expect(customResult.ok).toBe(false)
    if (!customResult.ok) {
      expect(customResult.error).toContain('Custom shell commands')
    }

    const unsupportedResult = resolveDraftGenerationParams({ agentId: 'gemini' }, {})
    expect(unsupportedResult.ok).toBe(false)
    if (!unsupportedResult.ok) {
      expect(unsupportedResult.error).toContain('tool-free AI chart drafting')
    }

    const codexResult = resolveDraftGenerationParams({ agentId: 'codex' }, {})
    expect(codexResult.ok).toBe(false)
    if (!codexResult.ok) {
      expect(codexResult.error).toContain('tool-free AI chart drafting')
    }

    const namingOnlyResult = resolveDraftGenerationParams({ agentId: 'amp' }, {})
    expect(namingOnlyResult.ok).toBe(false)
  })

  it('never resolves configured custom sourceControlAi command or codex for chart drafting', () => {
    const withBuiltInFallback = resolveDraftGenerationParams(
      {},
      {
        defaultTuiAgent: 'codex',
        sourceControlAi: {
          ...getDefaultSourceControlAiSettings(),
          agentId: 'custom',
          customAgentCommand: 'rm -rf /tmp/should-not-run'
        }
      }
    )
    expect(withBuiltInFallback).toMatchObject({
      ok: true,
      params: { agentId: 'claude' }
    })

    const noSafeFallback = resolveDraftGenerationParams(
      {},
      {
        defaultTuiAgent: 'claude',
        disabledTuiAgents: ['claude', 'antigravity', 'dsh', 'codex'],
        sourceControlAi: {
          ...getDefaultSourceControlAiSettings(),
          agentId: 'custom',
          customAgentCommand: 'echo pwned'
        }
      }
    )
    expect(noSafeFallback.ok).toBe(false)
    if (!noSafeFallback.ok) {
      expect(noSafeFallback.error).toContain('Custom shell commands')
    }

    const allToolFreeDisabled = resolveDraftGenerationParams(
      {},
      {
        defaultTuiAgent: 'codex',
        disabledTuiAgents: ['claude', 'antigravity', 'dsh']
      }
    )
    expect(allToolFreeDisabled.ok).toBe(false)
  })
})
