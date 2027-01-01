// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '@/lib/agent-session/navigation/native-chat-open-subagent'
import {
  dispatchAppCommand,
  registerAppCommandDispatcher
} from '@/lib/app-commands/app-command-dispatch'
import { executePluginCommand } from '@/lib/plugins/commands/plugin-command-execution'
import { findPluginCommandForKeybinding } from '@/lib/plugins/commands/plugin-command-keybindings'
import { structuredConversationCommandRunner } from '@/components/native-chat/session/structured/writes/structured-conversation-command-send'
import {
  canDispatchNativeChatPtyClear,
  supportsNativeChatPtyClear
} from '@/components/native-chat/composer/submit/native-chat-pty-clear-command'
import type { ActivePluginCommand } from '@/store/plugins/catalog/plugin-contribution-catalog'
import {
  canClearFocusedNativeChat,
  clearFocusedNativeChat,
  registerNativeChatClearTarget,
  resolveFocusedNativeChatClearTarget
} from './native-chat-clear-target'

const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
  document.body.replaceChildren()
})

function mountNativeChatPane(options: { canClear?: () => boolean; onClear?: () => boolean } = {}) {
  const root = document.createElement('div')
  root.setAttribute('data-native-chat-root', 'true')
  root.tabIndex = -1

  const composer = document.createElement('div')
  composer.setAttribute('data-native-chat-prompt-editor', 'true')
  composer.tabIndex = 0
  root.appendChild(composer)
  document.body.appendChild(root)

  const clearSpy = vi.fn(options.onClear ?? (() => true))
  const unregister = registerNativeChatClearTarget(root, {
    canClear: options.canClear ?? (() => true),
    clear: clearSpy
  })
  cleanups.push(unregister)
  return { root, composer, clearSpy, unregister }
}

function makeChatClearPluginCommand(): ActivePluginCommand {
  return {
    pluginKey: 'acme.quick-commands',
    pluginName: 'Quick Commands',
    id: 'clear-chat',
    title: 'Clear Chat',
    context: 'global',
    handler: { type: 'built-in', action: 'chat.clear' },
    keybindings: [{ key: 'Mod+Shift+K', when: 'global' }]
  }
}

describe('focused Native Chat clear target', () => {
  it('clears only the focused Native Chat pane and leaves unfocused sibling panes untouched', () => {
    const first = mountNativeChatPane()
    const second = mountNativeChatPane()

    second.composer.focus()

    expect(canClearFocusedNativeChat()).toBe(true)
    expect(clearFocusedNativeChat()).toBe(true)
    expect(second.clearSpy).toHaveBeenCalledTimes(1)
    expect(first.clearSpy).not.toHaveBeenCalled()
  })

  it('acts when the pane root itself is focused without touching any composer text', () => {
    const pane = mountNativeChatPane()
    pane.composer.textContent = 'keep my unsent draft'
    pane.root.focus()

    expect(canClearFocusedNativeChat()).toBe(true)
    expect(clearFocusedNativeChat()).toBe(true)
    expect(pane.clearSpy).toHaveBeenCalledTimes(1)
    expect(pane.composer.textContent).toBe('keep my unsent draft')
  })

  it('is unavailable when focus is outside Native Chat (terminal, editor, sidebar, or body)', () => {
    const pane = mountNativeChatPane()

    const terminalInput = document.createElement('textarea')
    terminalInput.className = 'xterm-helper-textarea'
    document.body.appendChild(terminalInput)
    terminalInput.focus()
    expect(canClearFocusedNativeChat()).toBe(false)
    expect(clearFocusedNativeChat()).toBe(false)

    const editorInput = document.createElement('textarea')
    editorInput.className = 'monaco-editor'
    document.body.appendChild(editorInput)
    editorInput.focus()
    expect(canClearFocusedNativeChat()).toBe(false)
    expect(clearFocusedNativeChat()).toBe(false)

    editorInput.blur()
    expect(canClearFocusedNativeChat()).toBe(false)
    expect(clearFocusedNativeChat()).toBe(false)
    expect(pane.clearSpy).not.toHaveBeenCalled()
  })

  it('is unavailable behind an open modal dialog or a subagent sheet', () => {
    const pane = mountNativeChatPane()
    pane.composer.focus()
    expect(canClearFocusedNativeChat()).toBe(true)

    const backdrop = document.createElement('div')
    backdrop.setAttribute('data-slot', 'dialog-overlay')
    backdrop.setAttribute('data-state', 'open')
    Object.defineProperty(backdrop, 'checkVisibility', { value: () => true })
    document.body.appendChild(backdrop)

    expect(canClearFocusedNativeChat()).toBe(false)
    expect(clearFocusedNativeChat()).toBe(false)

    backdrop.remove()
    expect(canClearFocusedNativeChat()).toBe(true)

    const sheet = document.createElement('div')
    sheet.setAttribute(NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE, 'true')
    pane.root.appendChild(sheet)

    expect(canClearFocusedNativeChat()).toBe(false)
    expect(clearFocusedNativeChat()).toBe(false)
    expect(pane.clearSpy).not.toHaveBeenCalled()
  })

  it('respects pane-level /clear eligibility and cleans up on unmount', () => {
    let eligible = false
    const pane = mountNativeChatPane({ canClear: () => eligible })
    pane.composer.focus()

    expect(canClearFocusedNativeChat()).toBe(false)
    expect(clearFocusedNativeChat()).toBe(false)
    expect(pane.clearSpy).not.toHaveBeenCalled()

    eligible = true
    expect(canClearFocusedNativeChat()).toBe(true)

    pane.unregister()
    expect(resolveFocusedNativeChatClearTarget()).toBeNull()
    expect(clearFocusedNativeChat()).toBe(false)
    expect(pane.clearSpy).not.toHaveBeenCalled()
  })

  it('routes plugin keybindings for chat.clear only when a Native Chat pane is focused and eligible', async () => {
    const pane = mountNativeChatPane()
    const command = makeChatClearPluginCommand()
    const chord = { key: 'K', code: 'KeyK', metaKey: true, shiftKey: true }

    const terminalInput = document.createElement('textarea')
    terminalInput.className = 'xterm-helper-textarea'
    document.body.appendChild(terminalInput)
    terminalInput.focus()

    expect(findPluginCommandForKeybinding([command], chord, 'darwin', undefined, true)).toBeNull()

    const unregisterDispatcher = registerAppCommandDispatcher((actionId) =>
      actionId === 'chat.clear' ? clearFocusedNativeChat() : false
    )
    cleanups.push(unregisterDispatcher)

    await expect(executePluginCommand(command, 'plugin-keybinding')).rejects.toThrow(
      'built-in action is unavailable in the current context'
    )
    expect(dispatchAppCommand('chat.clear', 'plugin-host')).toBe(false)

    pane.composer.focus()
    expect(findPluginCommandForKeybinding([command], chord, 'darwin', undefined, true)).toEqual(
      command
    )
    await expect(executePluginCommand(command, 'plugin-keybinding')).resolves.toBeUndefined()
    expect(pane.clearSpy).toHaveBeenCalledTimes(1)
  })
})

describe('structuredConversationCommandRunner clear eligibility', () => {
  it('matches the /clear hold gate and runs the exact clear command path', async () => {
    const onClearSent = vi.fn(() => vi.fn())
    const send = vi.fn(async () => ({
      kind: 'done' as const,
      value: { command: 'clear' as const, state: 'completed' as const }
    }))
    const turnId: string | null = null
    const baseArgs = () => ({
      agentName: 'Claude',
      pending: { current: false },
      commandsWait: false,
      chat: {
        turnId,
        isWorking: false,
        queueSendsNext: false,
        backgroundTasks: { isMonitoring: false, show: false },
        submissions: []
      },
      prompts: [],
      rewindInFlight: { current: false },
      sends: [],
      items: () => [],
      onClearSent,
      send
    })

    const idle = structuredConversationCommandRunner(baseArgs())
    expect(idle.canClearConversation()).toBe(true)
    const outcome = await idle.runConversationCommand('clear')
    expect(outcome).toEqual({ accepted: true, error: null })
    expect(onClearSent).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledWith('clear', undefined, undefined)

    const working = structuredConversationCommandRunner({
      ...baseArgs(),
      chat: { ...baseArgs().chat, isWorking: true }
    })
    expect(working.canClearConversation()).toBe(false)

    const pendingCommand = structuredConversationCommandRunner({
      ...baseArgs(),
      pending: { current: true }
    })
    expect(pendingCommand.canClearConversation()).toBe(false)

    const monitoring = structuredConversationCommandRunner({
      ...baseArgs(),
      chat: { ...baseArgs().chat, backgroundTasks: { isMonitoring: true, show: true } }
    })
    expect(monitoring.canClearConversation()).toBe(false)

    const rewinding = structuredConversationCommandRunner({
      ...baseArgs(),
      rewindInFlight: { current: true }
    })
    expect(rewinding.canClearConversation()).toBe(false)
  })
})

describe('terminal-backed Native Chat clear eligibility', () => {
  it('checks active pane, agent support, working state, and live PTY target', () => {
    const base = {
      agent: 'claude' as const,
      isActive: true,
      disabled: false,
      held: false,
      isWorking: false,
      isDispatchingSessionOption: false,
      resolveTarget: () => ({ ptyId: 'pty-1' })
    }

    expect(supportsNativeChatPtyClear('claude')).toBe(true)
    expect(supportsNativeChatPtyClear('codex')).toBe(true)
    expect(supportsNativeChatPtyClear('grok')).toBe(false)

    expect(canDispatchNativeChatPtyClear(base)).toBe(true)
    expect(canDispatchNativeChatPtyClear({ ...base, isActive: false })).toBe(false)
    expect(canDispatchNativeChatPtyClear({ ...base, disabled: true })).toBe(false)
    expect(canDispatchNativeChatPtyClear({ ...base, held: true })).toBe(false)
    expect(canDispatchNativeChatPtyClear({ ...base, isWorking: true })).toBe(false)
    expect(canDispatchNativeChatPtyClear({ ...base, isDispatchingSessionOption: true })).toBe(false)
    expect(canDispatchNativeChatPtyClear({ ...base, resolveTarget: () => null })).toBe(false)
    expect(canDispatchNativeChatPtyClear({ ...base, agent: 'grok' })).toBe(false)
  })
})
