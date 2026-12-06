// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { handleAppMenuPasteRequest } from '@/lib/clipboard/menu/app-menu-paste'
import type { NativeChatComposerHandle } from '../composer/native-chat-composer-types'
import { useNativeChatPasteBridge } from './use-native-chat-paste-bridge'

const composer: NativeChatComposerHandle = {
  insertAgentReferences: () => false,
  focus: () => true,
  insertTypedText: () => false,
  acceptsText: () => true,
  appendText: () => {},
  handlePasteEvent: () => {},
  pasteFromClipboard: () => {},
  contains: () => false
}

it('leaves a menu paste in a focused chat visual frame to native paste', async () => {
  const root = document.createElement('div')
  const transcript = document.createElement('div')
  transcript.tabIndex = -1
  const visual = document.createElement('iframe')
  // A srcdoc frame like the shipped visual; happy-dom refuses to load a bare about:blank.
  visual.srcdoc = ''
  root.append(transcript, visual)
  document.body.append(root)
  renderHook(() =>
    useNativeChatPasteBridge({ rootRef: { current: root }, composerRef: { current: composer } })
  )
  const menuPaste = () =>
    handleAppMenuPasteRequest({
      readClipboardText: async () => 'pasted',
      performNativePaste: () => {}
    })

  transcript.focus()
  expect(await menuPaste()).toMatchObject({ status: 'handled' })
  visual.focus()
  expect(await menuPaste()).toEqual({ status: 'native-fallback', reason: 'no-owned-target' })
})
