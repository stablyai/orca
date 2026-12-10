// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  AGENT_CHAT_PERMISSION_MODES
} from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  NativeChatComposerPermissionPicker,
  NativeChatPermissionModePicker
} from './NativeChatPermissionModePicker'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const CLAUDE_CHOICES = [
  { value: 'ask', label: 'Ask' },
  { value: 'accept-edits', label: 'Accept edits' },
  { value: 'auto', label: 'Auto' },
  { value: 'full-access', label: 'Full access' }
] as const

function makeSurface(snapshot: SessionOptionDescriptor[]): SessionOptionsSurface {
  return {
    getSnapshot: () => snapshot,
    setOption: async () => ({ snapshot }),
    invokeAction: async () => ({ snapshot }),
    subscribe: () => () => {}
  }
}

function makeSnapshot(currentValue: string): SessionOptionDescriptor[] {
  return [
    {
      id: AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
      label: 'Permissions',
      valueSource: 'applied',
      transport: 'agent-session',
      settable: true,
      kind: {
        type: 'select',
        currentValue,
        choices: [...CLAUDE_CHOICES]
      }
    }
  ]
}

describe('NativeChatComposerPermissionPicker', () => {
  it('displays Full access when switching a Full access Claude chat to Codex', () => {
    const snapshot = makeSnapshot('full-access')
    render(
      <TooltipProvider>
        <NativeChatComposerPermissionPicker
          surface={makeSurface(snapshot)}
          snapshot={snapshot}
          agent="claude"
          switchAgent="codex"
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('button', { name: 'Permissions Full access' })).toBeTruthy()
  })

  it('displays Ask when switching an Accept edits Claude chat to Codex', () => {
    const snapshot = makeSnapshot('accept-edits')
    render(
      <TooltipProvider>
        <NativeChatComposerPermissionPicker
          surface={makeSurface(snapshot)}
          snapshot={snapshot}
          agent="claude"
          switchAgent="codex"
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('button', { name: 'Permissions Ask for approval' })).toBeTruthy()
  })

  it('marks the reported mode alone in an own-settings chat menu', async () => {
    render(
      <TooltipProvider>
        <NativeChatPermissionModePicker
          current="own"
          reported="auto"
          modes={AGENT_CHAT_PERMISSION_MODES}
          agent="claude"
          onSelect={vi.fn()}
        />
      </TooltipProvider>
    )

    fireEvent.keyDown(screen.getByRole('button'), { key: 'ArrowDown' })
    await screen.findByRole('menu')
    const checked = screen
      .getAllByRole('menuitemradio')
      .filter((row) => row.getAttribute('aria-checked') === 'true')
    expect(checked).toHaveLength(1)
    expect(checked[0].textContent).toContain('Approve for me')
  })
})
