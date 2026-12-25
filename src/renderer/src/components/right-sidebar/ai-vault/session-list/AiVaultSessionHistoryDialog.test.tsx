// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import AiVaultSessionHistoryDialog from './AiVaultSessionHistoryDialog'
import type { AiVaultPanelProps } from '../scope/ai-vault-panel-handle'

const panel = vi.hoisted((): { props: AiVaultPanelProps | null } => ({ props: null }))
vi.mock('../panel/AiVaultPanel', () => ({
  default: (props: AiVaultPanelProps) => {
    panel.props = props
    return null
  }
}))

function open(data: Record<string, unknown>) {
  useAppStore.setState({ activeModal: 'agent-session-history', modalData: data })
  return render(
    <ConfirmationDialogProvider>
      <AiVaultSessionHistoryDialog />
    </ConfirmationDialogProvider>
  )
}

afterEach(() => {
  cleanup()
  panel.props = null
  useAppStore.setState({ activeModal: 'none', modalData: {} })
})

describe('history row completion belongs to its opening', () => {
  it('ignores an asynchronous success after another opening took the slot', async () => {
    const first = open({ mode: 'browse', initialQuery: 'first' })
    const completed = panel.props?.onSessionOpened
    expect(completed).toBeTypeOf('function')
    first.unmount()
    const nextData = { mode: 'browse', initialQuery: 'second' }
    open(nextData)
    await act(async () => {
      await Promise.resolve().then(completed)
    })
    expect(useAppStore.getState().activeModal).toBe('agent-session-history')
    expect(useAppStore.getState().modalData).toBe(nextData)
    act(() => panel.props?.onSessionOpened?.())
    expect(useAppStore.getState().activeModal).toBe('none')
  })
})

describe('same-mount history slot replacement', () => {
  it('replaces the panel request and ignores the old opening callback', async () => {
    open({ mode: 'browse', initialQuery: 'first' })
    const completed = panel.props?.onSessionOpened
    expect(completed).toBeTypeOf('function')
    const nextData = { mode: 'browse', initialQuery: 'second' }
    act(() => useAppStore.setState({ modalData: nextData }))
    expect(panel.props?.initialQuery).toBe('second')
    await act(async () => {
      await Promise.resolve().then(completed)
    })
    expect(useAppStore.getState().modalData).toBe(nextData)
    expect(useAppStore.getState().activeModal).toBe('agent-session-history')
    act(() => panel.props?.onSessionOpened?.())
    expect(useAppStore.getState().activeModal).toBe('none')
  })
})
