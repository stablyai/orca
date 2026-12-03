import { describe, expect, it } from 'vitest'
import { runGenerationRequest } from './agent-generation-request'
import type { CommitMessageGenerationTarget } from './source-control-text-generation-types'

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
          : plan.args.includes('--effort')
            ? "error: unknown option '--effort'"
            : options.rejectsSessionFlag && plan.args[1] === '--no-session-persistence'
              ? "error: unknown option '--no-session-persistence'"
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
  params: { thinkingLevel?: string; agentArgs?: string } = { thinkingLevel: 'low' }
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
  it('retries once without --effort on 2.0.43-2.1.37', async () => {
    const cli = preEffortClaude({ hasDontAsk: true })
    const result = await generate(cli.target)
    expect(result).toMatchObject({ success: true, rawOutput: 'Add probe.txt' })
    expect(cli.calls.map((args) => args.includes('--effort'))).toEqual([true, false])
  })

  it('steps down for dontAsk and then --effort on 1.0.69-2.0.42', async () => {
    const cli = preEffortClaude({ hasDontAsk: false })
    const result = await generate(cli.target)
    expect(result).toMatchObject({ success: true, rawOutput: 'Add probe.txt' })
    expect(cli.calls.map((args) => [args.includes('dontAsk'), args.includes('--effort')])).toEqual([
      [true, true],
      [false, true],
      [false, false]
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

it('disables session writes and retains a literal user option across legacy fallbacks', async () => {
  const cli = preEffortClaude({ hasDontAsk: true, rejectsSessionFlag: true })
  const result = await generate(cli.target, {
    thinkingLevel: 'low',
    agentArgs: '--append-system-prompt "--no-session-persistence"'
  })
  expect(result).toMatchObject({ success: true, rawOutput: 'Add probe.txt' })
  expect(
    cli.calls.map((args) => [
      args.includes('--effort'),
      args[1] === '--no-session-persistence',
      args[args.indexOf('--append-system-prompt') + 1]
    ])
  ).toEqual([
    [true, true, '--no-session-persistence'],
    [false, true, '--no-session-persistence'],
    [false, false, '--no-session-persistence']
  ])
})
