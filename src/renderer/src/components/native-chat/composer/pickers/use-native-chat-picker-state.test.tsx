// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useState, type KeyboardEvent } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import type { SkillDiscoveryResult } from '../../../../../../shared/skills/discovery/skills'
import { useNativeChatComposerCaret } from '../editor/use-native-chat-composer-caret'
import { useNativeChatComposerKeyDown } from '../editor/use-native-chat-composer-keydown'
import { useNativeChatPickerState } from './use-native-chat-picker-state'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/store/index', async () => {
  const { create } = await import('zustand')
  return {
    useAppStore: create(() => ({
      tabsByWorktree: {},
      unifiedTabsByWorktree: {
        'global-floating-terminal': ['initial', 'chat'].map((id) => ({
          id,
          entityId: id,
          contentType: 'agent-session',
          agentSessionAgent: 'pi'
        }))
      },
      structuredSessionLaunchDirectoryByTabId: {
        initial: { sessionId: 'initial', launchDirectory: '/repo' }
      }
    }))
  }
})

const path = '/repo/.agents/skills'
const scan: SkillDiscoveryResult = {
  scannedAt: 1,
  sources: [
    { id: path, label: path, path, sourceKind: 'repo', providers: [], owner: null, exists: true }
  ],
  skills: [
    {
      id: 'my-skill',
      name: 'my-skill',
      description: null,
      providers: ['agent-skills'],
      sourceKind: 'repo',
      sourceLabel: path,
      rootPath: path,
      directoryPath: `${path}/my-skill`,
      skillFilePath: `${path}/my-skill/SKILL.md`,
      installed: true,
      updatedAt: null
    }
  ]
}

afterEach(cleanup)

it('keeps a Pi slash query through a new draft scope and its first directory scan', async () => {
  const pending = Promise.withResolvers<SkillDiscoveryResult>()
  vi.mocked(callRuntimeRpc).mockResolvedValueOnce(scan).mockReturnValue(pending.promise)
  const { result, rerender } = renderHook(
    (id: string) => {
      const [draft, setDraft] = useState('')
      const editor = {
        ...useNativeChatComposerCaret(id, draft.length),
        draft,
        setDraft,
        isComposing: () => false
      }
      const picker = useNativeChatPickerState({
        ...editor,
        agent: 'pi',
        terminalTabId: id,
        draftScopeKey: id,
        agentCommands: [{ name: 'help' }],
        recalledFromHistory: false,
        disabled: false,
        textareaRef: { current: null }
      })
      const keyDown = useNativeChatComposerKeyDown({
        ...editor,
        autocomplete: picker.autocomplete,
        mentionFiles: { files: [], loading: false, failed: false },
        completeMention: picker.completeMention,
        completePickerItem: picker.completeItem,
        dismissPicker: picker.dismiss,
        dispatchPickerCommand: () => {},
        interrupt: undefined,
        send: () => {}
      })
      const edit = (text: string) => {
        setDraft(text)
        editor.setCaret(text.length)
        picker.handleDraftOrCaretChange(text, text.length)
      }
      return { autocomplete: picker.autocomplete, draft, keyDown, edit }
    },
    { initialProps: 'initial' }
  )
  const ready = {
    mode: 'slash',
    query: 'mysk',
    skillStatus: 'ready',
    items: [{ token: '/skill:my-skill' }]
  }
  const loading = { mode: 'slash', query: 'mysk', skillStatus: 'loading', items: [] }
  await act(async () => result.current.edit('/mysk'))
  expect(result.current.autocomplete).toMatchObject(ready)
  rerender('chat')
  expect(result.current.autocomplete).toMatchObject(loading)
  act(() => {
    useAppStore.setState({
      structuredSessionLaunchDirectoryByTabId: {
        chat: { sessionId: 'chat', launchDirectory: '/repo/project' }
      }
    })
  })
  expect(result.current.autocomplete).toMatchObject(loading)
  await act(async () => pending.resolve(scan))
  expect(result.current.autocomplete).toMatchObject(ready)

  const press = (key: string) => {
    const event = { key, nativeEvent: {}, preventDefault() {} }
    act(() => result.current.keyDown(event as KeyboardEvent<HTMLElement>))
  }
  press('Escape')
  expect(result.current.autocomplete.mode).toBe('none')
  act(() => result.current.edit('mysk'))
  await act(async () => result.current.edit('/mysk'))
  expect(result.current.autocomplete).toMatchObject(ready)
  act(() => result.current.edit('mysk'))
  expect(result.current.autocomplete.mode).toBe('none')
  await act(async () => result.current.edit('/mysk'))
  press('Enter')
  expect(result.current.draft).toBe('/skill:my-skill ')
  expect(result.current.autocomplete.mode).toBe('none')
})
