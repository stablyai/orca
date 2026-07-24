import { expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { captureClosedTerminalTabSnapshot } from '@/store/terminals/tabs/recently-closed-terminal-tabs'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { buildSavedAgentResumeTabOptions } from './saved-agent-resume-tab-options'

it('uses the local Windows shell when another host publishes the same repo and worktree IDs', () => {
  vi.stubGlobal('navigator', { userAgent: 'Windows' })
  try {
    const worktree = makeWorktree({
      id: 'repo::C:\\project',
      repoId: 'repo',
      path: 'C:\\project',
      hostId: 'local'
    })
    const repo = {
      id: worktree.repoId,
      path: worktree.path,
      executionHostId: 'local' as const,
      displayName: 'Project',
      badgeColor: '#000000',
      addedAt: 0
    }
    useAppStore.setState({
      activeWorktreeId: worktree.id,
      activeWorkspaceExecutionHostId: 'local',
      repos: [
        { ...repo, path: '/project', executionHostId: 'ssh:remote', connectionId: 'remote' },
        repo
      ],
      worktreesByRepo: {
        repo: [{ ...worktree, path: '/project', hostId: 'ssh:remote' }, worktree]
      },
      settings: createGlobalSettingsFixture({ terminalWindowsShell: 'cmd.exe' })
    })

    const options = buildSavedAgentResumeTabOptions(
      useAppStore.getState(),
      worktree.id,
      { agent: 'claude', providerSession: { key: 'session_id', id: 'saved-conversation' } },
      { launchSource: 'shortcut' }
    )

    expect(options?.pendingStartup.command).toBe('claude "--resume" "saved-conversation"')
  } finally {
    useAppStore.setState(useAppStore.getInitialState(), true)
    vi.unstubAllGlobals()
  }
})

it('keeps the saved resume when a reopened tab closes before startup', () => {
  const state = useAppStore.getInitialState()
  const worktreeId = 'repo::/project'
  const tab = {
    id: 'tab',
    worktreeId,
    title: 'Terminal',
    ptyId: null,
    customTitle: null,
    color: null,
    createdAt: 1,
    sortOrder: 0
  }
  const saved = {
    agent: 'claude',
    providerSession: { key: 'session_id', id: 'conversation' },
    launchConfig: {
      agentCommand: 'claude',
      agentArgs: '--verbose',
      agentEnv: { TEST_AGENT_ENV: 'value' }
    },
    connectionId: 'ssh-host'
  } as const
  const resume = buildSavedAgentResumeTabOptions(state, worktreeId, saved, {
    launchSource: 'shortcut'
  })
  if (!resume) {
    throw new Error('The saved session has no startup plan')
  }
  const snapshot = captureClosedTerminalTabSnapshot(
    { ...state, pendingStartupByTabId: { [tab.id]: resume.pendingStartup } },
    worktreeId,
    tab,
    undefined
  )

  expect(snapshot.agentSession).toEqual(saved)
})
