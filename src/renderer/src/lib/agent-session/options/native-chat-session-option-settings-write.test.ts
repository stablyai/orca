// @vitest-environment happy-dom

import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { usePendingNativeChatOptions } from '@/components/worktree-creation/use-pending-native-chat-options'
import type { PendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation'
import {
  applyNativeChatSessionOptionSettingsMutation,
  structuredLaunchSeedOptions
} from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type {
  NativeChatSessionOptionSettingsMutation,
  PersistedNativeChatSessionOptions
} from '#shared/native-chat/input/native-chat-session-options'
import {
  disposeStructuredSessionSelection,
  structuredSessionSelectionController
} from './structured-agent-session-selection-controller'

const initial = useAppStore.getState()
let saved: PersistedNativeChatSessionOptions | undefined
const sessions = new Map<string, { agentCopy: string }>()

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  async callRuntimeRpc(
    _target: unknown,
    method: string,
    mutation: NativeChatSessionOptionSettingsMutation
  ) {
    if (method === 'settings.mutateNativeChatSessionOptions') {
      saved = applyNativeChatSessionOptionSettingsMutation(saved, mutation) ?? saved
    }
  }
}))
vi.mock('@/runtime/native-chat/status/structured-agent-session-status-feed', async (load) => ({
  ...(await load<object>()),
  getStructuredAgentSessionStatusFeed: () => ({ getSnapshot: () => sessions })
}))

afterEach(() => {
  saved = undefined
  sessions.clear()
  useAppStore.setState(initial, true)
})

const target = { kind: 'local' } as const

for (const agent of ['claude', 'codex'] as const) {
  const nextChat = () =>
    structuredLaunchSeedOptions({ nativeChatSessionOptions: saved }, agent, 'chat')

  it(`keeps a pending ${agent} copy's model out of new chats`, async () => {
    async function choose(model: string, agentCopy?: string) {
      const entry: PendingWorktreeCreation = {
        creationId: 'pending',
        phase: 'creating',
        status: 'creating',
        startedAt: 1,
        indeterminate: false,
        loaderVisible: true,
        request: {
          agent,
          repoId: 'repo',
          name: 'branch',
          setupDecision: 'skip',
          note: '',
          pendingFirstAgentMessageRename: false,
          startupPlan: null,
          quickPrompt: '',
          quickTelemetry: null,
          launchInputs: agentCopy ? { chatSessionOptions: { agentCopy } } : {}
        }
      }
      useAppStore.setState({ pendingWorktreeCreations: { pending: entry } })
      const { result, unmount } = renderHook(() =>
        usePendingNativeChatOptions(entry, 'local', undefined)
      )
      await waitFor(() => expect(result.current.surface.admits?.('model', model)).toBe(true))
      await result.current.surface.setOption('model', model)
      unmount()
      expect(
        useAppStore.getState().pendingWorktreeCreations.pending.request.launchInputs
          ?.chatSessionOptions?.model
      ).toBe(model)
    }
    await choose('ordinary')
    expect(nextChat()?.model).toBe('ordinary')
    await choose('other', `${agent}.work`)
    expect(nextChat()?.model).toBe('ordinary')
  })

  it(`keeps accepted ${agent} copy picks in the open chat`, () => {
    function choose(sessionId: string, model: string, effort: string) {
      const controller = structuredSessionSelectionController(target, sessionId, agent)
      for (const [key, value] of Object.entries({ model, effort })) {
        controller.settle(controller.issue(key, value, model), {
          kind: 'accepted',
          options: { model, effort }
        })
      }
      expect(controller.overlay()).toEqual({ model, effort })
      disposeStructuredSessionSelection(target, sessionId, agent)
    }
    choose('ordinary', 'first', 'low')
    expect(nextChat()).toMatchObject({ model: 'first', effort: 'low' })
    sessions.set('copy', { agentCopy: `${agent}.work` })
    choose('copy', 'second', 'high')
    expect(nextChat()).toMatchObject({ model: 'first', effort: 'low' })
    sessions.set('other-copy', { agentCopy: agent === 'codex' ? 'claude.work' : 'codex.work' })
    choose('other-copy', 'switched', 'high')
    expect(nextChat()).toMatchObject({ model: 'switched', effort: 'high' })
  })
}
