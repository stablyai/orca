import { expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../core'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { PROTECTED_COMMAND_METHODS } from './protected-command-methods'
import {
  ProtectedCommandAnswer,
  ProtectedCommandRequest
} from '../../../../../shared/rpc-contract/projects/protected-command-params'

const request = PROTECTED_COMMAND_METHODS.find((m) => m.name === 'project.requestProtectedCommand')!
const review = PROTECTED_COMMAND_METHODS.find((m) => m.name === 'project.reviewProtectedCommand')!
const answer = PROTECTED_COMMAND_METHODS.find((m) => m.name === 'project.answerProtectedCommand')!
const command = {
  projectId: 'demo',
  source: 'temporary',
  variable: 'TEST_TOKEN',
  cwd: process.cwd(),
  argv: [
    process.execPath,
    '-e',
    'console.log(process.env.TEST_TOKEN);console.error(process.env.TEST_TOKEN);process.exitCode=7'
  ]
}
function setup(paired = false) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only project membership and runtime identity are read.
  const runtime = {
    getRuntimeId: () => 'host',
    listProjects: () => [{ id: 'demo' }]
  } as unknown as OrcaRuntimeService
  const owner: RpcContext = paired
    ? {
        runtime,
        caller: { kind: 'paired-device', deviceId: 'desktop' },
        callerScope: { kind: 'runtime-paired', grants: [] },
        clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
      }
    : { runtime, caller: { kind: 'desktop' }, callerScope: { kind: 'owner' } }
  const control = new AbortController()
  const agent: RpcContext = {
    ...owner,
    signal: control.signal,
    caller: paired
      ? { kind: 'paired-device', deviceId: 'agent', agent: true }
      : { kind: 'local-cli' }
  }
  const start = async () => {
    const result = request.handler(ProtectedCommandRequest.parse(command), agent)
    const { command: pending } = await review.handler({ projectId: 'demo' }, owner)
    if (!pending) {
      throw new Error('Expected pending request')
    }
    return {
      result,
      decision: {
        projectId: 'demo',
        runtimeId: 'host',
        requestId: pending.requestId,
        approve: true,
        temporary: 'fixture-value'
      }
    }
  }
  return { owner, agent, start, control }
}

it.each([false, true])(
  'accepts a single desktop decision for exactly one command and redacts both streams (paired=%s)',
  async (paired) => {
    const { owner, agent, start } = setup(paired)
    const { result, decision } = await start()
    expect(() => answer.handler(decision, agent)).toThrow()
    expect(() =>
      answer.handler(decision, { ...owner, plugin: { key: 'test', name: 'test' } })
    ).toThrow()
    expect(() => answer.handler({ ...decision, runtimeId: 'another' }, owner)).toThrow()
    expect(() => answer.handler({ ...decision, projectId: 'another' }, owner)).toThrow()
    expect(() => answer.handler({ ...decision, temporary: undefined }, owner)).toThrow()
    expect(ProtectedCommandAnswer.safeParse({ ...decision, argv: ['other'] }).success).toBe(false)
    expect(answer.handler(decision, owner)).toEqual({ accepted: true })
    expect(() => answer.handler(decision, owner)).toThrow()
    expect(await result).toEqual({ code: 7, stdout: '[redacted]\n', stderr: '[redacted]\n' })
  }
)

it('retires unanswered requests on decline, client cancellation and expiry', async () => {
  const { start, owner, control } = setup()
  const first = await start()
  answer.handler({ ...first.decision, approve: false, temporary: undefined }, owner)
  await expect(first.result).rejects.toThrow('declined')
  const second = await start()
  expect(() => answer.handler(first.decision, owner)).toThrow()
  control.abort()
  await expect(second.result).rejects.toThrow('cancelled')
  expect(() => answer.handler(second.decision, owner)).toThrow()
  vi.useFakeTimers()
  try {
    const other = setup()
    const expired = await other.start()
    vi.advanceTimersByTime(120001)
    expect(() => answer.handler(expired.decision, other.owner)).toThrow()
    await expect(expired.result).rejects.toThrow('expired')
  } finally {
    vi.useRealTimers()
  }
})
