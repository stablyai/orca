import { describe, expect, it } from 'vitest'
import { runGenerationRequest } from './agent-generation-request'
import type { CommitMessageGenerationTarget } from './source-control-text-generation-types'

it.each(['claude', 'custom'] as const)(
  'preserves literal draft content from %s',
  async (agentId) => {
    for (const draft of [
      '{"text":"hello","other":"keep"}',
      'Log:\n[Tokens] 1024\nKeep this line.',
      '<think>Keep this example.</think>\nExplain the tags.',
      'Treat </think> as a literal marker.'
    ]) {
      const result = await runGenerationRequest({
        params: { agentId, model: 'sonnet', customAgentCommand: 'writer' },
        prompt: 'Rewrite the draft.',
        target: {
          kind: 'remote',
          cwd: '/repo',
          missingBinaryLocation: 'remote host',
          execute: async () => ({
            stdout: draft.replaceAll('\n', '\r\n'),
            stderr: '',
            exitCode: 0,
            timedOut: false
          })
        },
        operation: 'prompt-rewrite',
        spawnAgent: () => {
          throw new Error('remote targets never spawn locally')
        }
      })
      expect(result).toMatchObject({ success: true, rawOutput: draft })
    }
  }
)

describe('runGenerationRequest on a pre-dontAsk Claude CLI under an enterprise MCP config', () => {
  function enterpriseOldClaude() {
    const calls: string[][] = []
    const target: CommitMessageGenerationTarget = {
      kind: 'remote',
      cwd: '/repo',
      missingBinaryLocation: 'remote host',
      execute: async (plan) => {
        calls.push(plan.args)
        const refusal = plan.args.includes('--strict-mcp-config')
          ? 'You cannot use --strict-mcp-config when an enterprise MCP config is present'
          : plan.args.includes('dontAsk')
            ? "error: option '--permission-mode <mode>' argument 'dontAsk' is invalid."
            : null
        return refusal
          ? { stdout: '', stderr: refusal, exitCode: 1, timedOut: false }
          : { stdout: 'Cleaned.', stderr: '', exitCode: 0, timedOut: false }
      }
    }
    return { calls, target }
  }

  it('stops tool-free dictation cleanup with a coded failure instead of loading MCP tools', async () => {
    const cli = enterpriseOldClaude()
    const result = await runGenerationRequest({
      params: { agentId: 'claude', model: 'haiku' },
      prompt: 'Clean this up.',
      target: cli.target,
      operation: 'dictation-cleanup',
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(result).toMatchObject({ success: false, errorCode: 'claudeCliCannotRunToolFree' })
    expect(cli.calls).toHaveLength(2)
  })
})

describe('runGenerationRequest Claude session persistence fallback', () => {
  function persistenceRefusingClaude() {
    const calls: string[][] = []
    const target: CommitMessageGenerationTarget = {
      kind: 'remote',
      cwd: '/repo',
      missingBinaryLocation: 'remote host',
      execute: async (plan) => {
        calls.push(plan.args)
        if (plan.args.includes('--no-session-persistence')) {
          return {
            stdout: '',
            stderr: "error: unknown option '--no-session-persistence'",
            exitCode: 1,
            timedOut: false
          }
        }
        return { stdout: 'Cleaned.', stderr: '', exitCode: 0, timedOut: false }
      }
    }
    return { calls, target }
  }

  it('refuses the no-session-persistence retry for prompt rewrites', async () => {
    const cli = persistenceRefusingClaude()
    const result = await runGenerationRequest({
      params: { agentId: 'claude', model: 'sonnet' },
      prompt: 'Rewrite the draft.',
      target: cli.target,
      operation: 'prompt-rewrite',
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })

    expect(result.success).toBe(false)
    expect(cli.calls).toHaveLength(1)
    expect(cli.calls[0]).toContain('--no-session-persistence')
  })

  it('keeps the retry for dictation cleanup', async () => {
    const cli = persistenceRefusingClaude()
    const result = await runGenerationRequest({
      params: { agentId: 'claude', model: 'haiku' },
      prompt: 'Clean this up.',
      target: cli.target,
      operation: 'dictation-cleanup',
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })

    expect(result).toMatchObject({ success: true, rawOutput: 'Cleaned.' })
    expect(cli.calls).toHaveLength(2)
    expect(cli.calls[0]).toContain('--no-session-persistence')
    expect(cli.calls[1]).not.toContain('--no-session-persistence')
  })
})
