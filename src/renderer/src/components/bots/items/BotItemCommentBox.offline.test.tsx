// @vitest-environment happy-dom
import type { RefObject } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import { getDictationComposerTarget } from '../../dictation/dictation-composer-registry'
import {
  createDictationKeptRecording,
  type DictationKeptRecording
} from '../../dictation/dictation-kept-recording'
import type { DictationSession } from '../../dictation/dictation-session-machine'
import { createDictationTranscriptDelivery } from '../../dictation/dictation-transcript-delivery'
import { useDictationQueuedSend } from '../../dictation/use-dictation-queued-send'
import { clearNativeChatComposerDraftsForTests } from '../../native-chat/drafts/native-chat-draft-reset'
import { BotItemCommentBox } from './BotItemCommentBox'
import { BotItemOfflineContext } from './bot-item-offline-context'

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
})

const NOW = 1_800_000_000_000

const bot: Bot = {
  id: 'agent',
  name: 'Agent',
  hostId: 'local',
  folder: 'agent',
  folderWorkspaceId: 'fw-agent',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat',
  createdAt: NOW,
  updatedAt: NOW
}

function setupDictatedCommentBox(initialOffline: boolean, itemUid: string) {
  const item = makeTestBotItem(1, { uid: itemUid })
  const onSend = vi.fn<Parameters<typeof BotItemCommentBox>[0]['onSend']>(() => null)
  const sessionRef: RefObject<DictationSession> = {
    current: { phase: 'listening', run: 1, sessionId: 'dictation-session', heardFinalText: false }
  }
  const keptRef: RefObject<DictationKeptRecording | null> = { current: null }
  let release = async (_run: number, _confirmed: boolean): Promise<void> => {}
  let queuedKind: ReturnType<typeof useDictationQueuedSend>['queuedKind'] = null

  function DictationController(): null {
    const controller = useDictationQueuedSend(sessionRef, keptRef)
    release = controller.release
    queuedKind = controller.queuedKind
    return null
  }

  const tree = (offline: boolean): React.JSX.Element => (
    <TooltipProvider>
      <DictationController />
      <BotItemOfflineContext value={offline}>
        <BotItemCommentBox bot={bot} item={item} attachTo={null} onSend={onSend} />
      </BotItemOfflineContext>
    </TooltipProvider>
  )

  const view = render(tree(initialOffline))
  const box = view.container.querySelector<HTMLElement>('[data-native-chat-composer-scope]')
  if (!box) {
    throw new Error('comment box root not rendered')
  }
  const composer = getDictationComposerTarget(box)
  if (!composer) {
    throw new Error('comment box dictation target not registered')
  }
  const target = { kind: 'composer' as const, ...composer, root: box }
  const deliver = createDictationTranscriptDelivery()
  keptRef.current = createDictationKeptRecording(target, deliver, {})

  return {
    onSend,
    textbox: screen.getByRole('textbox'),
    getQueuedKind: () => queuedKind,
    setOffline: (offline: boolean) => view.rerender(tree(offline)),
    finishDictation: async (text: string) => {
      act(() => {
        deliver(text, target)
      })
      await act(() => release(1, true))
      await act(async () => {})
    }
  }
}

it('does not queue a send on Enter while offline and dictating, and never auto-sends on reconnect', async () => {
  const { onSend, textbox, getQueuedKind, setOffline, finishDictation } = setupDictatedCommentBox(
    true,
    'item-offline-dictation'
  )

  fireEvent.keyDown(textbox, { key: 'Enter' })
  expect(getQueuedKind()).toBeNull()
  expect(onSend).not.toHaveBeenCalled()

  setOffline(false)
  await finishDictation('Ship it after reconnect')

  expect(onSend).not.toHaveBeenCalled()
  expect(textbox.textContent).toBe('Ship it after reconnect')
})

it('queues and sends on Enter when online and dictating', async () => {
  const { onSend, textbox, getQueuedKind, finishDictation } = setupDictatedCommentBox(
    false,
    'item-online-dictation'
  )

  fireEvent.keyDown(textbox, { key: 'Enter' })
  expect(getQueuedKind()).toBe('chat')
  expect(onSend).not.toHaveBeenCalled()

  await finishDictation('Ship it now')

  expect(onSend).toHaveBeenCalledTimes(1)
  expect(onSend.mock.calls[0]?.[0]).toBe('Ship it now')
})
