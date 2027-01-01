import { describe, expect, it } from 'vitest'
import {
  composerToolbarMenuScope,
  reconcileComposerToolbarMenu,
  type ComposerToolbarMenuState
} from './native-chat-composer-toolbar-menu'

describe('nativeChatComposerToolbarMenu', () => {
  it('stays open while scope is unchanged', () => {
    const scope = composerToolbarMenuScope('chat-a', false)
    const state: ComposerToolbarMenuState = { open: true, scope }

    expect(reconcileComposerToolbarMenu(state, scope)).toEqual({
      open: true,
      resetState: null
    })
  })

  it('clears stored open state when switching chats so returning to chat A does not reopen the menu', () => {
    const scopeA = composerToolbarMenuScope('chat-a', false)
    const scopeB = composerToolbarMenuScope('chat-b', false)

    let state: ComposerToolbarMenuState = { open: true, scope: scopeA }

    const onSwitchToB = reconcileComposerToolbarMenu(state, scopeB)
    expect(onSwitchToB).toEqual({
      open: false,
      resetState: { open: false, scope: scopeB }
    })
    state = onSwitchToB.resetState ?? state

    const onReturnToA = reconcileComposerToolbarMenu(state, scopeA)
    expect(onReturnToA).toEqual({
      open: false,
      resetState: null
    })
  })

  it('clears stored open state across compact -> expanded -> compact transitions', () => {
    const inlineScope = composerToolbarMenuScope('chat-a', true)
    const barScope = composerToolbarMenuScope('chat-a', false)

    let state: ComposerToolbarMenuState = { open: true, scope: inlineScope }

    const onExpand = reconcileComposerToolbarMenu(state, barScope)
    expect(onExpand).toEqual({
      open: false,
      resetState: { open: false, scope: barScope }
    })
    state = onExpand.resetState ?? state

    const onShrinkBack = reconcileComposerToolbarMenu(state, inlineScope)
    expect(onShrinkBack).toEqual({
      open: false,
      resetState: null
    })
  })
})
