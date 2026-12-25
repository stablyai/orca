// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvatarGenerationCapability } from '../../../../../shared/avatar-generation/avatar-generation-contract'
import {
  readAvatarCapability,
  refreshAvatarCapability,
  setAvatarAgentStatus,
  useAntigravitySignInCheck
} from './avatar-generation-capability-store'

const capability = vi.fn<() => Promise<AvatarGenerationCapability>>()
const signIn = vi.fn<() => Promise<'ready' | 'signed-out'>>()
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const statusOf = (agent: string) =>
  readAvatarCapability()?.find((entry) => entry.agent === agent)?.status

beforeEach(async () => {
  vi.useFakeTimers()
  Reflect.set(window, 'api', { avatarGeneration: { capability, antigravitySignIn: signIn } })
  // The store outlives a test: no agents first, so nothing known is kept.
  capability.mockResolvedValueOnce({ agents: [] }).mockResolvedValue({
    agents: [
      { agent: 'codex', status: 'ready' },
      { agent: 'antigravity', status: 'checking' }
    ]
  })
  refreshAvatarCapability()
  await settle()
  refreshAvatarCapability()
  await settle()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.resetAllMocks()
  Reflect.deleteProperty(window, 'api')
})

describe('the Antigravity sign-in in an open picker', () => {
  it.each([
    ['fails', () => Promise.reject(new Error('bridge')), 0],
    ['never answers', () => new Promise<never>(() => {}), 3_000]
  ])('stops checking when the check %s', async (_name, answer, ms) => {
    expect(signIn).not.toHaveBeenCalled()
    signIn.mockImplementation(answer)
    renderHook(() => useAntigravitySignInCheck())
    await settle()
    await settle(ms)
    expect(statusOf('antigravity')).toBe('ready')
  })

  it.each([
    ['signed-out', 'ready'],
    ['ready', 'signed-out']
  ] as const)('keeps a run that ended %s over a check that says %s late', async (ended, late) => {
    let answer: (status: 'ready' | 'signed-out') => void = () => {}
    signIn.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    renderHook(() => useAntigravitySignInCheck())
    setAvatarAgentStatus('antigravity', ended)
    answer(late)
    await settle()
    expect(statusOf('antigravity')).toBe(ended)
  })

  it('keeps a run that ended signed out over an older look at the installed agents', async () => {
    refreshAvatarCapability()
    setAvatarAgentStatus('codex', 'signed-out')
    await settle()
    expect(statusOf('codex')).toBe('signed-out')
  })
})
