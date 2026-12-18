import { describe, expect, it } from 'vitest'
import type { ResolvedSourceControlAiGenerationParams } from '../../shared/source-control/ai/source-control-ai-operation-resolution'
import { generateBranchName } from './requests/source-control-text-generation-requests'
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

// Mirrors the published CLIs' commander errors (2.0.42 checks choices before unknown options).
function preEffortClaude(options: { hasDontAsk: boolean; rejectsSessionFlag?: boolean }) {
  const calls: string[][] = []
  const target: CommitMessageGenerationTarget = {
    kind: 'remote',
    cwd: '/repo',
    missingBinaryLocation: 'remote host',
    execute: async (plan) => {
      calls.push(plan.args)
      const refusal =
        !options.hasDontAsk && plan.args.includes('dontAsk')
          ? "error: option '--permission-mode <mode>' argument 'dontAsk' is invalid. Allowed choices are acceptEdits, bypassPermissions, default, plan."
          : options.rejectsSessionFlag && plan.args[1] === '--no-session-persistence'
            ? "error: unknown option '--no-session-persistence'"
            : plan.args.includes('--effort')
              ? "error: unknown option '--effort'"
              : null
      return refusal
        ? { stdout: '', stderr: refusal, exitCode: 1, timedOut: false }
        : { stdout: 'Add probe.txt', stderr: '', exitCode: 0, timedOut: false }
    }
  }
  return { calls, target }
}

function generate(
  target: CommitMessageGenerationTarget,
  params: Partial<ResolvedSourceControlAiGenerationParams> = { thinkingLevel: 'low' }
) {
  return runGenerationRequest({
    params: { agentId: 'claude', model: 'sonnet', ...params },
    prompt: 'Write a commit message.',
    target,
    operation: 'commit-message',
    spawnAgent: () => {
      throw new Error('remote targets never spawn locally')
    }
  })
}

describe('runGenerationRequest on Claude CLIs before --effort', () => {
  it('retries once without --effort on 2.0.63-2.1.37', async () => {
    const cli = preEffortClaude({ hasDontAsk: true })
    const result = await generate(cli.target)
    expect(result).toMatchObject({ success: true, rawOutput: 'Add probe.txt' })
    expect(cli.calls.map((args) => args.includes('--effort'))).toEqual([true, false])
  })

  it('steps down for dontAsk, the session flag and then --effort on 1.0.69-2.0.42, keeping a literal user value', async () => {
    const cli = preEffortClaude({ hasDontAsk: false, rejectsSessionFlag: true })
    const result = await generate(cli.target, {
      thinkingLevel: 'low',
      agentArgs: '--append-system-prompt "--no-session-persistence"'
    })
    expect(result).toMatchObject({ success: true, rawOutput: 'Add probe.txt' })
    expect(
      cli.calls.map((args) => [
        args.includes('dontAsk'),
        args[1] === '--no-session-persistence',
        args.includes('--effort'),
        args[args.indexOf('--append-system-prompt') + 1]
      ])
    ).toEqual([
      [true, true, true, '--no-session-persistence'],
      [false, true, true, '--no-session-persistence'],
      [false, false, true, '--no-session-persistence'],
      [false, false, false, '--no-session-persistence']
    ])
  })

  it('does not retry when only the user passed --effort', async () => {
    const cli = preEffortClaude({ hasDontAsk: true })
    const result = await generate(cli.target, { agentArgs: '--effort high' })
    expect(result).toMatchObject({
      success: false,
      error: expect.stringContaining("unknown option '--effort'")
    })
    expect(cli.calls).toHaveLength(1)
  })
})

function preTrustCursor() {
  const calls: string[][] = []
  const target: CommitMessageGenerationTarget = {
    kind: 'remote',
    cwd: '/repo',
    missingBinaryLocation: 'remote host',
    execute: async (plan) => {
      calls.push(plan.args)
      return plan.args.includes('--trust')
        ? { stdout: '', stderr: "error: unknown option '--trust'", exitCode: 1, timedOut: false }
        : { stdout: 'Add probe.txt', stderr: '', exitCode: 0, timedOut: false }
    }
  }
  return { calls, target }
}

describe('runGenerationRequest on Cursor CLIs', () => {
  const cursor: ResolvedSourceControlAiGenerationParams = { agentId: 'cursor', model: 'auto' }

  it('retries once without --trust on builds that reject it', async () => {
    const cli = preTrustCursor()
    const result = await generate(cli.target, cursor)
    expect(result).toMatchObject({ success: true, rawOutput: 'Add probe.txt' })
    expect(cli.calls.map((args) => args.includes('--trust'))).toEqual([true, false])
    expect(cli.calls[1]).toEqual(cli.calls[0].filter((arg) => arg !== '--trust'))
  })

  it('does not retry when the user also passed --trust', async () => {
    const cli = preTrustCursor()
    const result = await generate(cli.target, { ...cursor, agentArgs: '--trust' })
    expect(result).toMatchObject({ success: false })
    expect(cli.calls).toHaveLength(1)
  })

  it('names the workspace from the answer following the model-routing notice', async () => {
    const result = await generateBranchName({
      params: cursor,
      context: { firstPrompt: 'Fix chat autonaming' },
      target: {
        kind: 'remote',
        cwd: '/repo',
        missingBinaryLocation: 'remote host',
        execute: async () => ({
          stdout: '> Auto routed to Claude Haiku 5.5\n\nfix-chat-autonaming\n',
          stderr: '',
          exitCode: 0,
          timedOut: false
        })
      },
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(result).toMatchObject({ success: true, slug: 'fix-chat-autonaming' })
  })
})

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

  it('runs other operations on the legacy tool policy', async () => {
    const cli = enterpriseOldClaude()
    const result = await generate(cli.target, {})
    expect(result).toMatchObject({ success: true, rawOutput: 'Cleaned.' })
    expect(cli.calls).toHaveLength(3)
  })
})
