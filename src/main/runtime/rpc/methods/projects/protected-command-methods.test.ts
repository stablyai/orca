import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { setFullWindowLiveChecker } from '../../../../host/full-window-broadcast-port'
import * as protonPass from '../../../../credentials/project-secrets/proton-pass-secret-provider'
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
afterEach(() => setFullWindowLiveChecker(null))

function setup(paired = false, desktopLive = () => true, protonPass = false) {
  setFullWindowLiveChecker(desktopLive)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal execution host with synthetic projects and desktop state.
  const runtime = {
    getRuntimeId: () => 'host',
    isAuthoritativeWindowLive: () => false,
    listProjects: () => [
      { id: 'demo', config: { secretConnectors: { protonPass: { enabled: protonPass } } } }
    ]
  } as unknown as OrcaRuntimeService
  const owner: RpcContext = { runtime, caller: { kind: 'desktop' }, callerScope: { kind: 'owner' } }
  const control = new AbortController()
  const agent: RpcContext = {
    runtime,
    callerScope: paired ? { kind: 'runtime-paired', grants: [] } : { kind: 'owner' },
    signal: control.signal,
    caller: paired
      ? { kind: 'paired-device', deviceId: 'agent', agent: true }
      : { kind: 'local-cli' }
  }
  const start = async (params = command) => {
    const result = request.handler(ProtectedCommandRequest.parse(params), agent)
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
    const pairedDesktop: RpcContext = {
      runtime: owner.runtime,
      caller: { kind: 'paired-device', deviceId: 'desktop' },
      callerScope: { kind: 'runtime-paired', grants: [] },
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
    }
    for (const caller of [agent, pairedDesktop]) {
      await expect(review.handler({ projectId: 'demo' }, caller)).rejects.toThrow()
      expect(() => answer.handler(decision, caller)).toThrow()
    }
    expect(
      ProtectedCommandAnswer.safeParse({ ...decision, temporary: 'first\nsecond' }).success
    ).toBe(false)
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

it('uses only the execution host’s connector and pending request for a paired CLI', async () => {
  const local = setup(false, () => true, false)
  const remote = setup(true, () => true, true)
  const params = { ...command, source: 'pass://Team/Demo/token' }
  await expect(request.handler(params, local.agent)).rejects.toThrow('enable Proton Pass')
  const waiting = request.handler(params, remote.agent)
  const key = { projectId: 'demo' }
  expect(await review.handler(key, local.owner)).toEqual({ command: null })
  const { command: pending } = await review.handler(key, remote.owner)
  expect(pending?.source).toBe('pass://Team/Demo/token')
  const decision = { ...key, runtimeId: 'host', requestId: pending!.requestId, approve: false }
  expect(() => answer.handler(decision, local.owner)).toThrow()
  answer.handler(decision, remote.owner)
  await expect(waiting).rejects.toThrow('declined')
})

it.each(['temporary', 'pass://Team/Demo/token'])(
  'refuses a changed program after review, including changes during lookup (%s)',
  async (source) => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-reviewed-'))
    const program = join(dir, 'check.exe')
    const replace = () => writeFile(program, '#!/bin/sh\nexit 1\n')
    const field = vi.spyOn(protonPass, 'readProtonPassField').mockImplementation(async () => {
      await replace()
      return { value: 'fixture-value' }
    })
    try {
      await writeFile(program, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
      const { start, owner } = setup(true, () => true, true)
      const { result, decision } = await start({ ...command, source, argv: [program] })
      if (source === 'temporary') {
        await replace()
      }
      const approval = {
        ...decision,
        temporary: source === 'temporary' ? decision.temporary : undefined
      }
      answer.handler(approval, owner)
      await expect(result).rejects.toThrow('executable changed')
      expect(() => answer.handler(approval, owner)).toThrow()
    } finally {
      field.mockRestore()
      await rm(dir, { recursive: true, force: true })
    }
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

it.each([false, true])(
  'refuses a missing desktop before request and on loss before approval (paired=%s)',
  async (paired) => {
    let live = false
    const { agent, owner, start } = setup(paired, () => live)
    await expect(request.handler(command, agent)).rejects.toThrow('desktop')
    live = true
    const { result, decision } = await start()
    live = false
    expect(await review.handler({ projectId: 'demo' }, owner)).toEqual({ command: null })
    expect(() => answer.handler(decision, owner)).toThrow('desktop')
    await expect(result).rejects.toThrow('cancelled')
    live = true
    expect(() => answer.handler(decision, owner)).toThrow()
  }
)
