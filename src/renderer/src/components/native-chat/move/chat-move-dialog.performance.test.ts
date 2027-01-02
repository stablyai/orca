// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { createElement, Profiler } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import NativeChatMoveDialog from './NativeChatMoveDialog'
import type { MoveComputer } from './use-chat-move-computers'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'

const hosts = vi.hoisted((): { rows: MoveComputer[]; reads: number } => ({ rows: [], reads: 0 }))
vi.mock('./use-chat-move-computers', () => ({
  useChatMoveComputers: () => {
    hosts.reads++
    return { rows: hosts.rows, settled: true }
  }
}))
vi.mock('@/components/host-picker/host-row-icon', () => ({ HostRowIcon: () => null }))
vi.mock('@/runtime/native-chat/chat-move-runs', () => ({ runChatMove: vi.fn() }))
vi.mock('@/runtime/hosts/display/computer-name', () => ({ readComputerName: async () => 'Laptop' }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, text: string) => text
}))
vi.mock('./NativeChatMoveRowFix', () => ({ NativeChatMoveRowFix: () => null }))
vi.mock('@/runtime/hosts/connections/runtime-environment-explicit-connect', () => ({}))
vi.mock('@/store/actions', () => ({ appStoreActions: {} }))
afterEach(cleanup)
it.each(['removed', 'disabled'])(
  'keeps focus inside the chooser when a focused computer is %s and closes on Escape',
  (change) => {
    hosts.rows = ['a', 'b'].map((id) => ({
      hostId: toRuntimeExecutionHostId(id),
      environmentId: id,
      label: id,
      reason: undefined
    }))
    const opener = document.createElement('button')
    document.body.append(opener)
    const onClose = vi.fn()
    const dialog = () =>
      createElement(NativeChatMoveDialog, {
        repoId: undefined,
        chat: { sessionId: 'chat-test', target: { kind: 'local' }, agent: 'claude' },
        opener: { current: opener },
        onClose
      })
    const view = render(dialog())
    const radio = screen.getAllByRole('radio')[0]!
    act(() => radio.focus())
    expect(document.activeElement).toBe(radio)
    hosts.rows =
      change === 'removed'
        ? hosts.rows.slice(1)
        : hosts.rows.map((row) => ({ ...row, reason: 'offline' }))
    view.rerender(dialog())
    expect(document.activeElement).toBe(screen.getByRole('dialog'))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    view.unmount()
    opener.remove()
  }
)

it('commits a settled chooser without restarting its render to rank hosts', () => {
  hosts.rows = []
  hosts.reads = 0
  const commits: number[] = []
  render(
    createElement(
      Profiler,
      {
        id: 'chooser',
        onRender: () => {
          commits.push(hosts.reads)
        }
      },
      createElement(NativeChatMoveDialog, {
        repoId: undefined,
        chat: { sessionId: 'chat-test', target: { kind: 'local' }, agent: 'claude' },
        opener: { current: null },
        onClose: vi.fn()
      })
    )
  )
  expect(commits[0]).toBe(1)
})
