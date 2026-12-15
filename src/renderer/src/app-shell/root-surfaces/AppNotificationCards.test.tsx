// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../store/index'
import type { AgentCliUpdateHost } from '../../store/slices/runtime-host-updates/agent-cli-updates'
import { AppNotificationCards } from './AppNotificationCards'

vi.mock('../../components/star-nag/StarNagCard', () => ({
  StarNagCard: () => null
}))
vi.mock('../../components/unexpected-signout/UnexpectedSignoutCard', () => ({
  UnexpectedSignoutCard: () => null
}))
vi.mock(
  '../../components/terminal-pane/provider-notices/codex-settings/CodexSharedSettingsNoticeCard',
  () => ({
    CodexSharedSettingsNoticeCard: () => null
  })
)

const initial = useAppStore.getState()

const CODEX_UPDATE = {
  agent: 'codex' as const,
  installedVersion: '0.114.0',
  latestVersion: '0.115.0',
  command: 'npm install -g @openai/codex@latest',
  runnable: true
}

function renderCards(): ReturnType<typeof render> {
  return render(
    <AppNotificationCards
      activeView="terminal"
      shouldMountUpdateCard={false}
      chatUiHereCornerCardOpen={false}
      onChatUiHereCornerCardClose={() => {}}
    />
  )
}

describe('AppNotificationCards AgentCliUpdateCard', () => {
  beforeEach(() => {
    window.localStorage.clear()
    useAppStore.setState(initial, true)
  })

  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    useAppStore.setState(initial, true)
    vi.restoreAllMocks()
  })

  it('keeps AgentCliUpdateCard unmounted until agentCliUpdates has entries, then mounts and offers updates', async () => {
    const getItemSpy = vi.spyOn(Storage.prototype, 'getItem')

    renderCards()
    await act(async () => {
      await Promise.resolve()
    })
    expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    expect(getItemSpy).not.toHaveBeenCalledWith('orca.agentCliUpdateCard.v1')

    act(() => {
      useAppStore.setState({
        agentCliUpdates: new Map<string, AgentCliUpdateHost>([
          ['', { updates: [CODEX_UPDATE], runs: {} }]
        ])
      })
    })

    const card = await screen.findByRole('complementary', { name: 'Agent CLI updates' })
    expect(card.textContent).toContain('1 CLI update')
    expect(screen.getByRole('button', { name: 'Update 1' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()
  })

  it('stays mounted through the done view when an update settles and unmounts when cleared', async () => {
    const runAgentCliUpdate = vi.fn(async () => {
      useAppStore.setState({
        agentCliUpdates: new Map<string, AgentCliUpdateHost>([
          ['', { updates: [CODEX_UPDATE], runs: { codex: { phase: 'running' } } }]
        ])
      })
      return true
    })

    useAppStore.setState({
      agentCliUpdates: new Map<string, AgentCliUpdateHost>([
        ['', { updates: [CODEX_UPDATE], runs: {} }]
      ]),
      runAgentCliUpdate
    })

    renderCards()
    const updateButton = await screen.findByRole('button', { name: 'Update 1' })
    fireEvent.click(updateButton)

    expect(runAgentCliUpdate).toHaveBeenCalledWith({ kind: 'local' }, 'codex')
    expect(screen.getByRole('complementary', { name: 'Agent CLI updates' }).textContent).toContain(
      'Updating 1 of 1 CLI'
    )
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()

    act(() => {
      useAppStore.setState({
        agentCliUpdates: new Map<string, AgentCliUpdateHost>([
          ['', { updates: [], runs: {}, updated: { codex: true } }]
        ])
      })
    })

    expect(screen.getByRole('complementary', { name: 'Agent CLI updates' }).textContent).toContain(
      '1 CLI updated'
    )
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()

    act(() => {
      useAppStore.getState().clearAgentCliUpdates()
    })

    await waitFor(() => {
      expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    })
  })

  it('dismisses the failed CLI update toast via the close button without a Later button', async () => {
    const runAgentCliUpdate = vi.fn(async () => {
      useAppStore.setState({
        agentCliUpdates: new Map<string, AgentCliUpdateHost>([
          [
            '',
            {
              updates: [CODEX_UPDATE],
              runs: {
                codex: { phase: 'failed', output: 'update failed', finishedAt: 1_760_000_000_000 }
              }
            }
          ]
        ])
      })
      return false
    })

    useAppStore.setState({
      agentCliUpdates: new Map<string, AgentCliUpdateHost>([
        ['', { updates: [CODEX_UPDATE], runs: {} }]
      ]),
      runAgentCliUpdate
    })

    renderCards()
    fireEvent.click(await screen.findByRole('button', { name: 'Update 1' }))

    expect(
      (await screen.findByRole('complementary', { name: 'Agent CLI updates' })).textContent
    ).toContain('1 update failed')
    expect(screen.getByRole('button', { name: 'Retry 1' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    await waitFor(() => {
      expect(screen.queryByRole('complementary', { name: 'Agent CLI updates' })).toBeNull()
    })
  })
})
