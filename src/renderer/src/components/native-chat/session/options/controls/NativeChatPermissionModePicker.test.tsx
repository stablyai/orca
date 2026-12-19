// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatComposerPermissionPicker } from './NativeChatPermissionModePicker'
import { nativeChatPermissionModeDescription } from './native-chat-permission-mode-labels'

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

  it('describes Command Code Approve for me as policy-limited rather than reviewed', () => {
    expect(nativeChatPermissionModeDescription('auto', 'command-code')).toBe(
      'Runs only what its policy already allows; denies the rest'
    )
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
})
