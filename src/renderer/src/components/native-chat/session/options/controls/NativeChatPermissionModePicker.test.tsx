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

  it('displays Codex settings when switching a Full access Claude chat to Codex with a Codex own override', () => {
    const snapshot = makeSnapshot('full-access')
    render(
      <TooltipProvider>
        <NativeChatComposerPermissionPicker
          surface={makeSurface(snapshot)}
          snapshot={snapshot}
          agent="claude"
          switchAgent="codex"
          switchPermissionSettings={{
            agentPermissionDefault: 'full-access',
            agentPermissionOverrides: { codex: 'own' }
          }}
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('button', { name: 'Permissions Codex settings' })).toBeTruthy()
  })

  it('displays Approve for me when switching a Full access Claude chat to Codex with a Codex auto override', () => {
    const snapshot = makeSnapshot('full-access')
    render(
      <TooltipProvider>
        <NativeChatComposerPermissionPicker
          surface={makeSurface(snapshot)}
          snapshot={snapshot}
          agent="claude"
          switchAgent="codex"
          switchPermissionSettings={{
            agentPermissionDefault: 'full-access',
            agentPermissionOverrides: { codex: 'auto' }
          }}
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('button', { name: 'Permissions Approve for me' })).toBeTruthy()
  })

  it('keeps Full access when switching Claude to Codex with only an all-agents Ask default', () => {
    const snapshot = makeSnapshot('full-access')
    render(
      <TooltipProvider>
        <NativeChatComposerPermissionPicker
          surface={makeSurface(snapshot)}
          snapshot={snapshot}
          agent="claude"
          switchAgent="codex"
          switchPermissionSettings={{ agentPermissionDefault: 'ask' }}
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('button', { name: 'Permissions Full access' })).toBeTruthy()
  })

  it('displays Ask for approval when switching an own Codex chat to Claude under an Ask default', () => {
    const snapshot = makeSnapshot('own')
    render(
      <TooltipProvider>
        <NativeChatComposerPermissionPicker
          surface={makeSurface(snapshot)}
          snapshot={snapshot}
          agent="codex"
          switchAgent="claude"
          switchPermissionSettings={{ agentPermissionDefault: 'ask' }}
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('button', { name: 'Permissions Ask for approval' })).toBeTruthy()
  })

  it('uses the pinned bot permission instead of per-agent Settings overrides when previewing a switch', () => {
    const snapshot = makeSnapshot('full-access')
    render(
      <TooltipProvider>
        <NativeChatComposerPermissionPicker
          surface={makeSurface(snapshot)}
          snapshot={snapshot}
          agent="claude"
          switchAgent="codex"
          switchPinnedPermissionMode="full-access"
          switchPermissionSettings={{
            agentPermissionDefault: 'full-access',
            agentPermissionOverrides: { codex: 'own' }
          }}
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('button', { name: 'Permissions Full access' })).toBeTruthy()
  })

  it('reflects a narrower staged target permission in the switch preview without widening', () => {
    const fullAccess = makeSnapshot('full-access')
    const { rerender } = render(
      <TooltipProvider>
        <NativeChatComposerPermissionPicker
          surface={makeSurface(fullAccess)}
          snapshot={fullAccess}
          agent="claude"
          switchAgent="codex"
          switchPermissionMode="auto"
          switchPermissionSettings={{
            agentPermissionDefault: 'full-access',
            agentPermissionOverrides: { codex: 'own' }
          }}
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('button', { name: 'Permissions Approve for me' })).toBeTruthy()

    const ask = makeSnapshot('ask')
    rerender(
      <TooltipProvider>
        <NativeChatComposerPermissionPicker
          surface={makeSurface(ask)}
          snapshot={ask}
          agent="claude"
          switchAgent="codex"
          switchPermissionMode="full-access"
        />
      </TooltipProvider>
    )

    expect(screen.getByRole('button', { name: 'Permissions Ask for approval' })).toBeTruthy()
  })
})
