// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ManagedRuntimeInstallObservation } from '@/runtime/hosts/installation/use-managed-runtime-install'
import { useNativeChatInstallSlot } from './NativeChatInstallSlot'
import { useNativeChatHarnessSwitch } from '../session/options/structured/use-native-chat-harness-switch'
import { clearNativeChatComposerDraftsForTests } from '../drafts/native-chat-draft-reset'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../drafts/native-chat-composer-draft-storage'
import { hydrateNativeChatComposerDrafts } from '../drafts/native-chat-composer-draft-load'

vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

vi.mock('@/runtime/hosts/installation/use-managed-runtime-install', () => ({
  useManagedRuntimeInstall: (_target: unknown, agent: string): ManagedRuntimeInstallObservation =>
    agent === 'omp' ? missingRuntime(agent) : { kind: 'inactive' }
}))

vi.mock('../session/status/structured-agent-session-status-hooks', () => ({
  useStructuredAgentSessionAgentCopy: () => null,
  useStructuredAgentSessionOwnLogin: () => false
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: () => Promise.resolve({ ok: true })
}))

function missingRuntime(agent: string): ManagedRuntimeInstallObservation {
  return {
    kind: 'active',
    subject: { target: { kind: 'local' }, runtimeId: null, agent },
    snapshot: {
      kind: 'known',
      state: {
        agent,
        revision: 1,
        available: true,
        version: '1.0.0',
        installedVersion: null,
        installedCurrent: false,
        source: null,
        operation: null
      }
    },
    removable: false
  }
}

beforeEach(async () => {
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  await hydrateNativeChatComposerDrafts()
})

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
})

it('lets a chat whose agent is missing send to an installed pick', async () => {
  const target = { kind: 'local' as const }
  const hook = renderHook(() => {
    const harnessSwitch = useNativeChatHarnessSwitch({
      sessionId: 'session',
      target,
      activeAgent: 'omp',
      transportEnabled: true
    })
    const install = useNativeChatInstallSlot(
      { target, agent: 'omp', isVisible: true, sessionId: 'session' },
      'strip',
      false,
      harnessSwitch
    )
    return { harnessSwitch, install }
  })
  expect(hook.result.current.install.slot.kind).toBe('install')
  expect(hook.result.current.install.sendBlockedReason).not.toBeNull()

  await act(async () => {
    await hook.result.current.harnessSwitch?.switchTo('claude')
  })

  const { harnessSwitch, install } = hook.result.current
  expect(install.agent).toBe('claude')
  expect(install.slot.kind).toBe('none')
  expect(install.sendBlockedReason).toBeNull()
  expect(harnessSwitch?.targetSelection?.agent).toBe('claude')
})
