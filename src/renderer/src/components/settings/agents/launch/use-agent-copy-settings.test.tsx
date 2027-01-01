// @vitest-environment happy-dom

import { parseAgentDefaultEnvDraft } from '@/components/agent/launch-settings/agent-default-env-draft'
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { useAgentCopySettings } from './use-agent-copy-settings'

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

const initialState = useAppStore.getState()

function setup(agentCopies: GlobalSettings['agentCopies'], saveFails = false) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the copy writes read only agentCopies and the base agent's slots.
  let settings = { agentCopies, agentCmdOverrides: { claude: 'claude-base' } } as GlobalSettings
  useAppStore.setState({ settings })
  const updateSettings = vi.fn(async (updates: Partial<GlobalSettings>) => {
    if (saveFails) {
      throw new Error('disk full')
    }
    settings = { ...settings, ...updates }
    useAppStore.setState({ settings })
  })
  const { result } = renderHook(() =>
    useAgentCopySettings({ settings: useAppStore.getState().settings ?? settings, updateSettings })
  )
  const saved = () => useAppStore.getState().settings?.agentCopies ?? []
  return { result, saved }
}

afterEach(() => {
  useAppStore.setState(initialState, true)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('agent copy writes', () => {
  it('saves a quoted copy folder and token without shell quotes', async () => {
    const { result, saved } = setup([{ id: 'claude.a', name: 'A', agent: 'claude' }])
    vi.stubGlobal('api', { platform: { get: () => ({ platform: 'linux' }) } })
    const { env } = parseAgentDefaultEnvDraft(
      `CLAUDE_CONFIG_DIR="~/Work Account" CLAUDE_CODE_OAUTH_TOKEN='fixture'`
    )
    await act(() => result.current.saveEnvironment('claude.a')('claude', env))
    expect(saved()[0]?.env).toEqual({
      CLAUDE_CONFIG_DIR: '~/Work Account',
      CLAUDE_CODE_OAUTH_TOKEN: 'fixture'
    })
  })

  it('keeps a copy edit made under its old id while the id change was saving', async () => {
    const { result, saved } = setup([{ id: 'claude.a', name: 'A', agent: 'claude' }])
    await act(async () => {
      const moved = result.current.changeId('claude.a', 'claude.b')
      const renamed = result.current.rename('claude.a', 'Renamed')
      await Promise.all([moved, renamed])
    })
    expect(saved()).toEqual([{ id: 'claude.b', name: 'Renamed', agent: 'claude' }])
  })

  it('leaves the copy unchanged when another copy took the id first', async () => {
    const { result, saved } = setup([
      { id: 'claude.a', name: 'A', agent: 'claude' },
      { id: 'claude.b', name: 'B', agent: 'claude' }
    ])
    await act(() => result.current.changeId('claude.a', 'claude.b'))
    expect(saved().map((copy) => copy.id)).toEqual(['claude.a', 'claude.b'])
    expect(toast.error).toHaveBeenCalledWith('Another copy has this ID.')
  })

  it('saves only the field that was edited', async () => {
    const { result, saved } = setup([{ id: 'claude.a', name: 'A', agent: 'claude' }])
    await act(async () => {
      await Promise.all([
        result.current.rename('claude.a', 'New name'),
        result.current.changeId('claude.a', 'claude.new-id')
      ])
    })
    expect(saved()).toEqual([{ id: 'claude.new-id', name: 'New name', agent: 'claude' }])
  })

  it('reports an edit to a copy that is gone instead of dropping it', async () => {
    const { result } = setup([])
    await act(async () => {
      await expect(result.current.rename('claude.gone', 'X')).rejects.toThrow(
        'Unknown agent copy "claude.gone"'
      )
    })
    expect(toast.error).toHaveBeenCalled()
  })

  it('duplicates a copy from its latest saved values, after an edit still saving', async () => {
    const { result, saved } = setup([
      { id: 'claude.a', name: 'A', agent: 'claude', command: 'old' }
    ])
    await act(async () => {
      const edit = result.current.rename('claude.a', 'A2')
      result.current.duplicate({ id: 'claude', label: 'Claude' }, 'claude.a')
      await edit
      await vi.waitFor(() => expect(saved()).toHaveLength(2))
    })
    expect(saved()[1]).toMatchObject({ agent: 'claude', name: 'A2 copy', command: 'old' })
  })

  it('sends edits to a copy that took a vacated id to that copy, not to the one renamed away', async () => {
    const { result, saved } = setup([
      { id: 'claude.a', name: 'A', agent: 'claude' },
      { id: 'claude.c', name: 'C', agent: 'claude' }
    ])
    await act(() => result.current.changeId('claude.a', 'claude.b'))
    await act(() => result.current.changeId('claude.c', 'claude.a'))
    await act(() => result.current.rename('claude.a', 'New A'))
    await act(() => result.current.remove('claude.a'))
    expect(saved()).toEqual([{ id: 'claude.b', name: 'A', agent: 'claude' }])
  })

  it('duplicates nothing when the copy to duplicate was deleted first', async () => {
    const { result, saved } = setup([{ id: 'claude.a', name: 'A', agent: 'claude' }])
    await act(async () => {
      const removed = result.current.remove('claude.a')
      result.current.duplicate({ id: 'claude', label: 'Claude' }, 'claude.a')
      await removed
      await vi.waitFor(() => expect(toast.error).toHaveBeenCalled())
    })
    expect(saved()).toEqual([])
  })

  it('sends edits to a duplicate that took a vacated id to the duplicate', async () => {
    const { result, saved } = setup([])
    const claude = { id: 'claude' as const, label: 'Claude' }
    await act(async () => {
      result.current.duplicate(claude)
      await vi.waitFor(() => expect(saved()).toHaveLength(1))
    })
    const first = saved()[0]!.id
    await act(() => result.current.changeId(first, 'claude.b'))
    await act(async () => {
      result.current.duplicate(claude)
      await vi.waitFor(() => expect(saved()).toHaveLength(2))
    })
    expect(saved()[1]!.id).toBe(first)
    await act(() => result.current.remove(first))
    expect(saved().map((copy) => copy.id)).toEqual(['claude.b'])
  })

  it("keeps the original copy's queued edit on it when a duplicate takes its old id meanwhile", async () => {
    const { result, saved } = setup([{ id: 'claude.claude-copy', name: 'A', agent: 'claude' }])
    await act(async () => {
      const moved = result.current.changeId('claude.claude-copy', 'claude.b')
      result.current.duplicate({ id: 'claude', label: 'Claude' })
      const edited = result.current.rename('claude.claude-copy', 'Edited')
      await Promise.all([moved, edited])
    })
    expect(saved()).toEqual([
      { id: 'claude.b', name: 'Edited', agent: 'claude' },
      expect.objectContaining({ id: 'claude.claude-copy', name: 'Claude copy' })
    ])
  })

  it('reports a Duplicate whose save fails once, without an unhandled rejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const { result } = setup([], true)
      await act(async () => {
        result.current.duplicate({ id: 'claude', label: 'Claude' })
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(toast.error).toHaveBeenCalledTimes(1)
      expect(toast.success).not.toHaveBeenCalled()
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })
})
