// @vitest-environment happy-dom

import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import {
  NativeChatViewTabContext,
  releaseNativeChatViewTabs
} from '../../pane/ownership/native-chat-view-memory'
import { useComposerModelShortcut, type ComposerModelSurface } from './use-composer-model-shortcut'
import type { AgentSessionModelCatalogResult } from '../../../../../../shared/agent-session/agent-session-wire'
import type { SessionOptionDescriptor } from '../../../../../../shared/native-chat/input/native-chat-session-options'

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: vi.fn()
}))

const tab = { tabId: 'tab', worktreeId: 'worktree', conversation: 'session' }
function catalog(nextModel: string): AgentSessionModelCatalogResult {
  return {
    origin: 'live-session',
    fetchedAt: 0,
    models: [
      { id: 'model-a', label: 'Model A', isDefault: true, efforts: [] },
      { id: nextModel, label: nextModel, isDefault: false, efforts: [] }
    ]
  }
}

function descriptor(
  id: string,
  category: SessionOptionDescriptor['category'],
  currentValue: string,
  values: string[]
): SessionOptionDescriptor {
  return {
    id,
    label: id,
    category,
    kind: {
      type: 'select',
      currentValue,
      choices: values.map((value) => ({ value, label: value }))
    },
    settable: true,
    valueSource: 'applied',
    transport: 'agent-session'
  }
}

function Composer({ surface }: { surface: ComposerModelSurface }): React.JSX.Element {
  const shortcut = useComposerModelShortcut(surface)
  return <textarea aria-label="Message" onKeyDown={(event) => shortcut(event, false)} />
}

function press(editor: HTMLElement, key: 'ArrowRight' | 'ArrowUp'): void {
  fireEvent.keyDown(editor, { key, code: key, ctrlKey: true, shiftKey: true })
}

afterEach(() => {
  cleanup()
  releaseNativeChatViewTabs([tab.tabId])
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('lets a replacement composer use shortcuts before the released catalog request settles', async () => {
  useAppStore.setState({
    unifiedTabsByWorktree: {
      [tab.worktreeId]: [
        {
          id: tab.tabId,
          worktreeId: tab.worktreeId,
          contentType: 'agent-session',
          agentSessionAgent: 'codex',
          entityId: 'session',
          groupId: 'group',
          label: 'Chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    },
    keybindings: {
      'chat.nextModel': ['Ctrl+Shift+ArrowRight'],
      'chat.increaseReasoningEffort': ['Ctrl+Shift+ArrowUp']
    }
  })
  const options = [
    descriptor('model', 'model', 'model-a', ['model-a', 'model-b', 'model-c']),
    descriptor('effort', 'thought_level', 'medium', ['medium', 'high'])
  ]
  const writes: string[][] = []
  const makeSurface = (view: string): ComposerModelSurface => ({
    admits: () => true,
    getSnapshot: () => options,
    setSessionOption: async (id, value) => {
      writes.push([view, id, value])
      return true
    },
    setOption: async () => ({ snapshot: options }),
    invokeAction: async () => ({ snapshot: options }),
    subscribe: () => () => {},
    harness: {
      activeAgent: 'codex',
      selectedAgent: 'codex',
      pendingSwitch: null,
      switching: false,
      target: { kind: 'local' },
      switchTo: async () => false
    }
  })
  const original = Promise.withResolvers<AgentSessionModelCatalogResult>()
  const replacement = Promise.withResolvers<AgentSessionModelCatalogResult>()
  vi.mocked(callStructuredAgentSession)
    .mockReturnValueOnce(original.promise)
    .mockReturnValueOnce(replacement.promise)

  const view = (key: string, surface: ComposerModelSurface): React.JSX.Element => (
    <NativeChatViewTabContext value={tab}>
      <Composer key={key} surface={surface} />
    </NativeChatViewTabContext>
  )
  const { rerender } = render(view('original', makeSurface('original')))
  const oldEditor = screen.getByRole('textbox')
  oldEditor.focus()
  let blurred = false
  oldEditor.addEventListener('blur', () => {
    blurred = true
  })
  await act(async () => press(oldEditor, 'ArrowRight'))

  rerender(view('replacement', makeSurface('replacement')))
  const newEditor = screen.getByRole('textbox')
  newEditor.focus()
  expect(blurred).toBe(false)
  await act(async () => press(newEditor, 'ArrowUp'))
  expect(writes).toEqual([['replacement', 'effort', 'high']])

  await act(async () => press(newEditor, 'ArrowRight'))
  await act(async () => original.resolve(catalog('model-b')))
  expect(writes).toEqual([['replacement', 'effort', 'high']])
  await act(async () => {
    press(newEditor, 'ArrowUp')
    press(newEditor, 'ArrowRight')
  })
  expect(writes).toEqual([['replacement', 'effort', 'high']])

  await act(async () => replacement.resolve(catalog('model-c')))
  expect(writes).toEqual([
    ['replacement', 'effort', 'high'],
    ['replacement', 'model', 'model-c']
  ])
})
