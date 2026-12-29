// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store/index'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { ProjectedAgentMenuItems } from './AgentMenuItems'
import type { NewTabAgentMenuModel } from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'

const CUSTOM_AGENT = {
  id: 'aione',
  name: 'Aione Claude',
  agent: 'claude' as const,
  command: 'aione launch claude'
}

function settledEmptyRowsModel(executionHostId?: string): NewTabAgentMenuModel {
  return {
    state: 'settled',
    rows: [],
    detection: {
      detectedIds: ['claude'],
      isLoading: false,
      detectionFailed: false,
      isRefreshing: false,
      needsServerUpdate: false,
      refresh: async () => ['claude']
    },
    ...(executionHostId !== undefined
      ? {
          pickerContext: {
            workspace: { kind: 'git-worktree', worktreeId: 'wt-1' },
            executionHostId,
            settings: null,
            key: `ctx:${executionHostId}`
          }
        }
      : {})
  }
}

describe('ProjectedAgentMenuItems custom agent host boundary', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        customTuiAgents: [CUSTOM_AGENT]
      })
    })
  })

  afterEach(() => {
    cleanup()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('hides local custom agents on remote or unknown hosts even when built-in rows are empty', () => {
    for (const executionHostId of ['ssh:remote-box', 'runtime:env-1', undefined]) {
      render(
        <DropdownMenu open modal={false}>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent>
            <ProjectedAgentMenuItems
              model={settledEmptyRowsModel(executionHostId)}
              runLaunch={vi.fn()}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )
      expect(screen.queryByText(CUSTOM_AGENT.name)).toBeNull()
      cleanup()
    }
  })

  it('keeps local custom agents available when local built-in rows are empty', () => {
    const runLaunch = vi.fn()
    render(
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <ProjectedAgentMenuItems
            model={settledEmptyRowsModel(LOCAL_EXECUTION_HOST_ID)}
            runLaunch={runLaunch}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    )

    fireEvent.click(screen.getByText(CUSTOM_AGENT.name))
    expect(runLaunch).toHaveBeenCalledWith({
      kind: 'cli',
      agent: 'claude',
      custom: CUSTOM_AGENT,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
  })
})
