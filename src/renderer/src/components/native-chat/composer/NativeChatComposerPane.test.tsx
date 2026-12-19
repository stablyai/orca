// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { hydrateNativeChatComposerDrafts } from '../drafts/native-chat-composer-draft-load'
import { updateNativeChatComposerDraft } from '../drafts/native-chat-composer-draft-store'
import { readNativeChatComposerDraft } from '../drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '../drafts/native-chat-draft-reset'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../drafts/native-chat-composer-draft-storage'
import { NativeChatComposerPane } from './NativeChatComposerPane'
import type { NativeChatStructuredComposerTransport } from './submit/native-chat-structured-composer-transport'

function transport(conversationCommands: readonly ('clear' | 'compact')[]) {
  const dispatchCommand = vi.fn(async () => ({ handled: true, accepted: true, error: null }))
  const value: NativeChatStructuredComposerTransport = {
    capturePresentation: () => () => true,
    conversationCommands,
    dispatchCommand,
    send: vi.fn(() => true),
    optionsSurface: {
      getSnapshot: () => [],
      setOption: vi.fn(async () => ({ snapshot: [] })),
      invokeAction: vi.fn(async () => ({ snapshot: [] })),
      subscribe: () => () => {}
    },
    optionSnapshot: [],
    onError: vi.fn(),
    runtime: 'local',
    sessionId: 'session-1',
    runtimeEnvironmentId: null
  }
  return { value, dispatchCommand }
}

function renderPane(structuredTransport: NativeChatStructuredComposerTransport, paneKey: string) {
  return render(
    <TooltipProvider>
      <NativeChatComposerPane
        terminalTabId="tab-1"
        paneKey={paneKey}
        targetPtyId={null}
        agent="codex"
        structuredTransport={structuredTransport}
      />
    </TooltipProvider>
  )
}

beforeEach(async () => {
  localStorage.clear()
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  await hydrateNativeChatComposerDrafts()
})

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
})

it('clicking Clear submits /clear like picking it from the slash menu', async () => {
  const { value, dispatchCommand } = transport(['clear', 'compact'])
  renderPane(value, 'pane-clear')
  fireEvent.click(screen.getByRole('button', { name: 'Clear conversation context' }))
  await waitFor(() => expect(dispatchCommand).toHaveBeenCalledWith('/clear', expect.anything()))
  expect(dispatchCommand).toHaveBeenCalledTimes(1)
})

it('shows Compact only when the catalog offers it, whatever compact instructions say', async () => {
  const withCompact = transport(['clear', 'compact'])
  const first = renderPane(withCompact.value, 'pane-compact-on')
  expect(screen.getByRole('button', { name: 'Compact conversation context' })).toBeTruthy()
  first.unmount()

  const withoutCompact = transport(['clear'])
  renderPane(withoutCompact.value, 'pane-compact-off')
  expect(screen.queryByRole('button', { name: 'Compact conversation context' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Clear conversation context' })).toBeTruthy()
})

it('leaves a typed draft alone by staying disabled while it is present', async () => {
  const { value, dispatchCommand } = transport(['clear', 'compact'])
  updateNativeChatComposerDraft('pane-draft', { text: 'keep me' }, 'immediate')
  renderPane(value, 'pane-draft')
  const clear = screen.getByRole('button', { name: 'Clear conversation context' })
  expect(clear.hasAttribute('disabled')).toBe(true)
  fireEvent.click(clear)
  expect(dispatchCommand).not.toHaveBeenCalled()
  expect(readNativeChatComposerDraft('pane-draft').text).toBe('keep me')
})
