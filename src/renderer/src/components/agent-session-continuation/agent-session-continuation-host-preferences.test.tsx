// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import type React from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentSessionContinuationRequest } from '../../../../shared/agent-session/conversation-context/agent-session-continuation'

// A paired server's Agents settings (Gemini enabled and default) against this computer's.
type PickerProps = {
  agent: TuiAgent | null
  defaultAgent: TuiAgent | 'blank' | null
  model: { rows: { agent: TuiAgent }[] }
}
const host = vi.hoisted((): { inherited: boolean; picker: PickerProps | null } => ({
  inherited: false,
  picker: null
}))

const AGENTS: TuiAgent[] = ['claude', 'codex', 'gemini']

vi.mock('@/components/agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({
    model: {
      state: 'settled',
      rows: AGENTS.map((agent) => ({ agent, kind: 'terminal' }))
    },
    preferences: { defaultTuiAgent: 'gemini', disabledTuiAgents: [], agentLaunchChoices: {} },
    preferencesInherited: host.inherited,
    detection: { detectedIds: AGENTS, detectionFailed: false },
    contextKey: 'server',
    selectionFor: () => ({ ready: true })
  })
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program', () => ({
  agentsOfferedForLaunch: () => AGENTS
}))
vi.mock('@/lib/agent-session/launch/inventory/useAgentDetectionTarget', () => ({
  useAgentDetectionTargetForWorktree: () => null
}))
vi.mock('@/components/agent/AgentLaunchPicker', () => ({
  AgentLaunchPicker: (props: PickerProps) => {
    host.picker = props
    return null
  }
}))
vi.mock('@/components/ui/dialog', () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogDescription: Pass,
    DialogFooter: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass
  }
})
vi.mock('@/components/ui/dialog-parts', () => ({
  DialogCancel: () => null,
  DialogError: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
}))
vi.mock('@/components/ui/select', () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    Select: Pass,
    SelectContent: Pass,
    SelectItem: Pass,
    SelectTrigger: Pass,
    SelectValue: Pass
  }
})

const { AgentSessionContinuationDialog } = await import('./AgentSessionContinuationDialog')

const request: AgentSessionContinuationRequest = {
  source: { sourceAgent: 'claude', capturedText: 'Fixed the redirect.', sourceTitle: 'Fix login' },
  avoidSourceAgent: true,
  worktreeId: 'repo::/srv/work/fix-login',
  workspacePath: '/srv/work/fix-login',
  launchSource: 'sidebar'
}

beforeEach(() => {
  host.inherited = false
  host.picker = null
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/ada'),
      defaultTuiAgent: 'codex',
      disabledTuiAgents: ['gemini']
    }
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function picker() {
  render(<AgentSessionContinuationDialog open request={request} onOpenChange={() => {}} />)
  const shown = host.picker!
  return {
    offered: shown.model.rows.map((row) => row.agent),
    preselected: shown.agent,
    defaultAgent: shown.defaultAgent
  }
}

it("offers and preselects the paired server's agents by its own Agents settings", () => {
  expect(picker()).toEqual({
    offered: ['codex', 'gemini'],
    preselected: 'gemini',
    defaultAgent: 'gemini'
  })
})

it("keeps this computer's Agents settings while the server's are inherited", () => {
  host.inherited = true
  expect(picker()).toEqual({ offered: ['codex'], preselected: 'codex', defaultAgent: 'codex' })
})
