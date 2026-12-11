// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { AgentDashboardSettingsMenu } from './AgentDashboardSettingsMenu'
import AgentDashboardSidebarEntry from '../sidebar/AgentDashboardSidebarEntry'
import {
  replaceRecordEntries,
  replaceTabBuckets
} from '@/store/record-transitions/keyed-record-transitions'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

const initialAppState = useAppStore.getState()

describe('AgentDashboardSettingsMenu Show sleeping tabs toggle', () => {
  const updateSettingsSpy = vi.fn(async (updates: Partial<GlobalSettings>) => {
    useAppStore.setState((s) => ({
      settings: {
        ...(s.settings ?? getDefaultSettings('/tmp')),
        ...updates
      }
    }))
  })

  beforeEach(() => {
    updateSettingsSpy.mockClear()
    useAppStore.setState(initialAppState, true)
    useAppStore.setState((s) => ({
      settings: {
        ...(s.settings ?? getDefaultSettings('/tmp')),
        experimentalAgentDashboardShowIdle: false,
        experimentalAgentDashboardShowSleeping: false
      },
      updateSettings: updateSettingsSpy
    }))
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(initialAppState, true)
  })

  it('defaults to off and syncs Show sleeping tabs across in-window and pop-out menus without affecting Show idle agents', async () => {
    // Render in-window settings menu first.
    const inWindow = render(
      <TooltipProvider>
        <AgentDashboardSettingsMenu onSwitchToPopout={vi.fn()} />
      </TooltipProvider>
    )

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Agent Dashboard settings' }))
    const sleepingSwitch = await screen.findByRole('switch', { name: 'Show sleeping tabs' })
    const idleSwitch = screen.getByRole('switch', { name: 'Show idle agents' })

    expect(sleepingSwitch.getAttribute('aria-checked')).toBe('false')
    expect(idleSwitch.getAttribute('aria-checked')).toBe('false')

    // Turn on Show sleeping tabs from in-window board.
    fireEvent.click(sleepingSwitch)
    expect(updateSettingsSpy).toHaveBeenCalledWith({
      experimentalAgentDashboardShowSleeping: true
    })
    expect(useAppStore.getState().settings?.experimentalAgentDashboardShowSleeping).toBe(true)
    expect(useAppStore.getState().settings?.experimentalAgentDashboardShowIdle).toBe(false)
    expect(sleepingSwitch.getAttribute('aria-checked')).toBe('true')
    inWindow.unmount()

    // Render pop-out settings menu (no onSwitchToPopout): reflects the same setting and toggles off.
    render(
      <TooltipProvider>
        <AgentDashboardSettingsMenu />
      </TooltipProvider>
    )

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Agent Dashboard settings' }))
    const popoutSleepingSwitch = await screen.findByRole('switch', { name: 'Show sleeping tabs' })
    expect(popoutSleepingSwitch.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(popoutSleepingSwitch)
    expect(updateSettingsSpy).toHaveBeenCalledWith({
      experimentalAgentDashboardShowSleeping: false
    })
    expect(useAppStore.getState().settings?.experimentalAgentDashboardShowSleeping).toBe(false)
    expect(popoutSleepingSwitch.getAttribute('aria-checked')).toBe('false')
  })

  it('keeps AgentDashboardSidebarEntry Done count in sync with Show sleeping tabs', () => {
    const repoId = 'repo-sidebar'
    const wtAwake = `${repoId}::/wt/a`
    const wtSleeping = `${repoId}::/wt/s`
    const awakeTab: TerminalTab = {
      id: 'tab-a',
      ptyId: 'pty-a',
      worktreeId: wtAwake,
      title: 'a',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    const sleepingTab: TerminalTab = {
      id: 'tab-s',
      ptyId: null,
      worktreeId: wtSleeping,
      title: 's',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    useAppStore.setState((s) => ({
      repos: [
        {
          id: repoId,
          path: '/repos/sidebar',
          displayName: 'sidebar-repo',
          badgeColor: '#888888',
          addedAt: 1
        }
      ],
      worktreesByRepo: {
        [repoId]: [
          {
            id: wtAwake,
            repoId,
            path: '/wt/a',
            head: '1',
            branch: 'refs/heads/a',
            isBare: false,
            isMainWorktree: false,
            displayName: 'a',
            comment: '',
            linkedIssue: null,
            linkedPR: null,
            linkedLinearIssue: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 100
          },
          {
            id: wtSleeping,
            repoId,
            path: '/wt/s',
            head: '2',
            branch: 'refs/heads/s',
            isBare: false,
            isMainWorktree: false,
            displayName: 's',
            comment: '',
            linkedIssue: null,
            linkedPR: null,
            linkedLinearIssue: null,
            isArchived: false,
            isUnread: false,
            isPinned: false,
            sortOrder: 1,
            lastActivityAt: 100
          }
        ]
      },
      tabsByWorktree: replaceTabBuckets(s.tabsByWorktree, [
        [wtAwake, [awakeTab]],
        [wtSleeping, [sleepingTab]]
      ]),
      ptyIdsByTabId: replaceRecordEntries(s.ptyIdsByTabId, [
        ['tab-a', ['pty-a']],
        ['tab-s', []]
      ]),
      agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
        [
          'tab-a:00000000-0000-4000-8000-000000000001',
          {
            paneKey: 'tab-a:00000000-0000-4000-8000-000000000001',
            tabId: 'tab-a',
            worktreeId: wtAwake,
            agentType: 'claude',
            state: 'done',
            prompt: 'live',
            updatedAt: 100,
            stateStartedAt: 100,
            stateHistory: [{ state: 'done', prompt: '', startedAt: 100 }]
          }
        ],
        [
          'tab-s:00000000-0000-4000-8000-000000000002',
          {
            paneKey: 'tab-s:00000000-0000-4000-8000-000000000002',
            tabId: 'tab-s',
            worktreeId: wtSleeping,
            agentType: 'claude',
            state: 'done',
            prompt: 'sleeping',
            updatedAt: 100,
            stateStartedAt: 100,
            stateHistory: [{ state: 'done', prompt: '', startedAt: 100 }],
            paneSleep: { ptyId: 'pty-s' }
          }
        ]
      ])
    }))

    render(<AgentDashboardSidebarEntry />)
    expect(screen.getByLabelText('Done: 1')).toBeTruthy()

    act(() => {
      useAppStore.setState((s) => ({
        settings: {
          ...s.settings!,
          experimentalAgentDashboardShowSleeping: true
        }
      }))
    })
    expect(screen.getByLabelText('Done: 2')).toBeTruthy()

    act(() => {
      useAppStore.setState((s) => ({
        settings: {
          ...s.settings!,
          experimentalAgentDashboardShowSleeping: false
        }
      }))
    })
    expect(screen.getByLabelText('Done: 1')).toBeTruthy()
  })
})
