import { expect, it } from 'vitest'
import { VibePermissionPolicy } from './vibe-permission-policy'
import { vibeConfigOptions } from './vibe-session-options'
import type { VibeRequest } from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'

const sessionId = 'fixture'
const runtime = (name: string, bypass?: unknown) => ({
  config: { activeModel: { alias: 'fixture' } },
  approvalPolicies: [
    { name: 'ask' },
    { name: 'accept-edits' },
    { name: 'smart-approve' },
    { name: 'auto-approve' }
  ],
  activeApprovalPolicy: { name },
  bypassToolPermissions: bypass
})

it('only reports and admits the selected policy when native approvals agree with it', async () => {
  const reported: string[] = []
  const permissions = new VibePermissionPolicy(
    () => sessionId,
    (mode) => reported.push(mode)
  )
  let observed: Record<string, unknown> = runtime('ask', false)
  let admissions = 0
  const send: VibeRequest = async (method) => {
    if (method === 'runtime/read') {
      return { runtime: observed }
    }
    if (method === 'session/approvalPolicy/update') {
      return { status: 'applied', runtime: observed }
    }
    return ++admissions
  }
  const work = (method: string) => permissions.request(send, method, { sessionId })
  const choose = (approvalPolicy: string) =>
    permissions.request(send, 'session/approvalPolicy/update', { sessionId, approvalPolicy })
  const current = () =>
    vibeConfigOptions(observed, {}, permissions.observe(observed)).find((o) => o.id === 'mode')
      ?.currentValue

  expect(
    vibeConfigOptions(runtime('ask', true), {}).find((o) => o.id === 'mode')?.currentValue
  ).toBe('')
  expect(current()).toBe('ask')
  await expect(work('turn/start')).resolves.toBe(1)
  for (const unsafe of [
    runtime('ask', true),
    runtime('ask'),
    runtime('ask', 'false'),
    { ...runtime('ask', false), activeApprovalPolicy: null },
    { ...runtime('ask', false), activeApprovalPolicy: {} },
    runtime('auto-approve', true),
    runtime('other', false),
    { ...runtime('ask', false), approvalPolicies: [] }
  ]) {
    observed = unsafe
    expect(current()).toBe('')
    for (const method of [
      'turn/start',
      'turn/steer',
      'turn/retry',
      'session/turn/enqueue',
      'session/compact',
      'goal/set'
    ]) {
      await expect(work(method)).rejects.toThrow('tool permissions')
    }
  }
  expect(admissions).toBe(1)
  expect(reported).toEqual(['ask', ''])

  observed = runtime('accept-edits', true)
  await expect(choose('accept-edits')).rejects.toThrow('tool permissions')
  observed = runtime('accept-edits', false)
  await choose('accept-edits')
  expect(current()).toBe('accept-edits')
  await expect(work('turn/start')).resolves.toBe(2)

  for (const unsafe of [
    runtime('smart-approve', true),
    runtime('smart-approve'),
    runtime('auto-approve', true),
    { ...runtime('smart-approve', false), approvalPolicies: [{ name: 'ask' }] }
  ]) {
    observed = unsafe
    await expect(choose('smart-approve')).rejects.toThrow('tool permissions')
    await expect(work('turn/start')).rejects.toThrow('tool permissions')
    expect(current()).toBe('')
  }
  observed = runtime('smart-approve', false)
  await choose('smart-approve')
  expect(current()).toBe('smart-approve')
  await expect(work('turn/start')).resolves.toBe(3)
  observed = runtime('smart-approve', true)
  await expect(work('turn/start')).rejects.toThrow('tool permissions')

  observed = runtime('auto-approve', false)
  await expect(choose('auto-approve')).rejects.toThrow('tool permissions')
  observed = runtime('auto-approve', true)
  await expect(work('turn/start')).rejects.toThrow('tool permissions')
  await choose('auto-approve')
  expect(current()).toBe('auto-approve')
  await expect(work('turn/start')).resolves.toBe(4)
})

it('a restrictive pick invalidates an in-flight turn check and a pending write cannot admit work', async () => {
  const reported: string[] = []
  const permissions = new VibePermissionPolicy(
    () => sessionId,
    (mode) => reported.push(mode)
  )
  const waiting = Promise.withResolvers<unknown>()
  let checking = false
  let admissions = 0
  const send: VibeRequest = async (method) => {
    if (method === 'session/approvalPolicy/update') {
      return checking
        ? { status: 'pending', runtime: runtime('ask', false) }
        : { status: 'applied', runtime: runtime('auto-approve', true) }
    }
    if (method === 'runtime/read') {
      checking = true
      return waiting.promise
    }
    return ++admissions
  }
  const choose = (approvalPolicy: string) =>
    permissions.request(send, 'session/approvalPolicy/update', { sessionId, approvalPolicy })
  await choose('auto-approve')
  const turn = permissions.request(send, 'turn/start', { sessionId })
  const restrict = choose('ask')
  expect(reported.at(-1)).toBe('')
  await expect(restrict).rejects.toThrow('tool permissions')
  waiting.resolve({ runtime: runtime('auto-approve', true) })
  await expect(turn).rejects.toThrow('tool permissions')
  await expect(permissions.request(send, 'turn/start', { sessionId })).rejects.toThrow(
    'tool permissions'
  )
  expect(admissions).toBe(0)
})
