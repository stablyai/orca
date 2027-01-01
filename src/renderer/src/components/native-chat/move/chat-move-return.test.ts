// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import NativeChatMoveDialog from './NativeChatMoveDialog'

const ask = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/native-chat/chat-move-runs', () => ({ askChatMove: ask }))
vi.mock('@/runtime/hosts/display/computer-name', () => ({ readComputerName: async () => 'Laptop' }))
vi.mock('@/runtime/hosts/connections/runtime-host-connection-state', () => ({
  runtimeHostConnectionStateForEntry: () => 'connected'
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeStatusByEnvironmentId: () => new Map()
}))
vi.mock('@/store/use-app-store-keys', () => ({ useAppStoreFields: () => ({}) }))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => ({ runtimeStatusByEnvironmentId: new Map() }) }
}))
vi.mock('@/store/actions', () => ({ appStoreActions: {} }))
vi.mock('@/components/host-picker/host-row-icon', () => ({ HostRowIcon: () => null }))
vi.mock('@/components/bots/create/bot-create-server-accounts', () => ({
  useServerUpdatable: () => () => false
}))
vi.mock('@/runtime/hosts/connections/runtime-environment-explicit-connect', () => ({}))
vi.mock(
  '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability',
  () => ({})
)
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, text: string) => text
}))
afterEach(cleanup)
it('rechecks the source connection after a failed return to this computer', async () => {
  ask.mockResolvedValueOnce({ reason: 'invalid' }).mockResolvedValueOnce({ side: 'target' })
  await act(async () => {
    render(
      createElement(NativeChatMoveDialog, {
        chat: {
          sessionId: 'chat-test',
          target: { kind: 'environment', environmentId: 'studio' },
          agent: 'claude'
        },
        repoId: undefined,
        opener: { current: null },
        onClose: vi.fn()
      })
    )
  })
  expect(screen.getByRole('radio').hasAttribute('disabled')).toBe(true)
  const retry = screen.getByRole('button', { name: 'Try again' })
  await act(async () => {
    fireEvent.click(retry)
  })
  expect(screen.getByRole('radio').getAttribute('aria-checked')).toBe('true')
  expect(ask.mock.calls.map(([, params]) => params)).toEqual([
    { sessionId: 'chat-test', from: 'studio', to: null },
    { sessionId: 'chat-test', from: 'studio', to: null }
  ])
})
