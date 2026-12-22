// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AvatarGenerationCapability } from '../../../../shared/avatar-generation/avatar-generation-contract'
import {
  refreshAvatarCapability,
  useAvatarCapability,
  useOpenPickerSignInCheck
} from './avatar-generation-capability-store'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'api')
})

it('asks for the Antigravity sign-in only for an open picker, and holds nothing else up for it', async () => {
  const capability = vi.fn<() => Promise<AvatarGenerationCapability>>()
  const signIn = vi.fn<() => Promise<'ready' | 'signed-out'>>()
  Reflect.set(window, 'api', { avatarGeneration: { capability, antigravitySignIn: signIn } })
  const versions: AvatarGenerationCapability = {
    agents: [
      { agent: 'codex', status: 'ready' },
      { agent: 'antigravity', status: 'checking' }
    ]
  }
  const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
  const shown = renderHook(() => useAvatarCapability()).result
  const antigravity = () => shown.current?.find((entry) => entry.agent === 'antigravity')?.status

  // The startup check, alone.
  capability.mockResolvedValue(versions)
  refreshAvatarCapability()
  await flush()
  expect(shown.current).toEqual(versions.agents)
  expect(signIn).not.toHaveBeenCalled()

  // A picker opened while that check runs still gets its own sign-in answer, after Codex shows.
  let answerVersions: (answer: AvatarGenerationCapability) => void = () => {}
  capability.mockReturnValueOnce(new Promise((resolve) => (answerVersions = resolve)))
  refreshAvatarCapability()
  let answerSignIn: (answer: 'signed-out') => void = () => {}
  signIn.mockReturnValueOnce(new Promise((resolve) => (answerSignIn = resolve)))
  const picker = renderHook(() => useOpenPickerSignInCheck())
  answerVersions({ agents: [{ agent: 'grok', status: 'ready' }, ...versions.agents] })
  await flush()
  expect(shown.current?.map((entry) => entry.status)).toEqual(['ready', 'ready', 'checking'])
  expect(signIn).toHaveBeenCalledTimes(1)
  answerSignIn('signed-out')
  await flush()
  expect(antigravity()).toBe('signed-out')
  picker.unmount()

  // Closed, a later check asks nothing and keeps the answer; opened again, it is asked afresh.
  refreshAvatarCapability()
  await flush()
  expect(signIn).toHaveBeenCalledTimes(1)
  expect(antigravity()).toBe('signed-out')
  signIn.mockResolvedValue('ready')
  renderHook(() => useOpenPickerSignInCheck())
  await flush()
  expect(antigravity()).toBe('ready')
})
