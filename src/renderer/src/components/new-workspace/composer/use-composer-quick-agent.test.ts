// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import type { ComposerModalData } from './composer-modal-data'
import { useComposerQuickAgent } from './use-composer-quick-agent'

const host = vi.hoisted(() => ({ loaded: false }))
const ids = vi.hoisted(() => new Set(['claude'] as const))
vi.mock('@/components/agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({
    preferences: {},
    model: {
      state: 'settled',
      detection: { detectedIds: [...ids] },
      rows: entry.rows,
      pickerContext: {
        executionHostId: 'local',
        settings: host.loaded ? { agentLaunchChoices: { claude: entry.structured } } : null
      }
    },
    selectionFor: () => ({})
  })
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program', () => ({
  agentChoicePending: () => false
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program-acquisition', () => ({
  useAgentsOfferedForLaunch: () => ids
}))
vi.mock('@/lib/workspace/creation/composer-host-pairing', () => ({
  useComposerHostPairing: () => ({ matches: true })
}))
vi.mock('./use-composer-agent-preferences', () => ({
  useComposerAgentPreferences: () => ({ defaultTuiAgent: 'claude' })
}))

const entry: AgentPickerEntry = {
  agent: 'claude',
  label: 'Claude',
  rows: [{ kind: 'cli', agent: 'claude', executionHostId: 'local', chat: true }],
  surfaces: ['chat', 'terminal'],
  defaultSurface: 'chat',
  terminal: {},
  structured: { model: 'opus', options: { effort: 'high' } },
  catalog: { origin: 'unknown' },
  arguments: '--add-dir /base-only'
}
const draft = { agent: 'claude', surface: 'chat', choices: { model: 'opus' } } as const

function mount(modal: ComposerModalData = {}) {
  return renderHook(
    (project: string) => {
      const card = {
        selectedProjectId: project,
        detectedAgentIds: ids,
        agentRows: { target: { workspace: { executionHostId: 'local', repoId: project } } }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the project and agent rows are read.
      return useComposerQuickAgent(card as Parameters<typeof useComposerQuickAgent>[0], modal, {
        active: false,
        selected: false,
        agentRows: null
      })
    },
    { initialProps: 'one' }
  )
}

it.each(['another project', 'reopened base', 'reopened copy', 'start page draft'])(
  'restores base chat effort after a copy change in %s',
  (scenario) => {
    host.loaded = scenario === 'start page draft'
    const first = mount()
    act(() => first.result.current.handleQuickAgentChange('claude', 'chat', draft, entry))
    if (scenario === 'reopened copy' || scenario === 'start page draft') {
      act(() => first.result.current.onAgentCopyChange('claude.work'))
    }
    const agent = first.result.current.readAgentPick()!
    expect(JSON.stringify(agent)).not.toContain('base-only')
    const { result } =
      scenario === 'another project'
        ? first
        : scenario === 'start page draft'
          ? mount({
              resumed: {
                agent: structuredClone(agent),
                places: {},
                command: '',
                projectless: false
              }
            })
          : mount({
              reopened: true,
              resumed: { agent, agentWasInUse: true, places: {}, command: '', projectless: false }
            })
    if (scenario === 'another project') {
      first.rerender('two')
    }
    if (!result.current.agentCopy) {
      act(() => result.current.onAgentCopyChange('claude.work'))
    }
    const copy = result.current.readPickerInputs().launchInputs
    expect(copy?.chatSessionOptions ?? copy?.sessionOptions).toEqual({
      model: 'opus',
      agentCopy: 'claude.work'
    })
    act(() => result.current.onAgentCopyChange(null))
    const base = result.current.readPickerInputs().launchInputs
    expect(base?.chatSessionOptions ?? base?.sessionOptions).toEqual({
      model: 'opus',
      effort: 'high'
    })
  }
)
