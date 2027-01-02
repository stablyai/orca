import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildAgentAvailabilitySettingsUpdate,
  DEFAULT_DISABLED_TUI_AGENTS,
  isTuiAgentEnabled,
  pickTuiAgent
} from '../../shared/agent-launch/catalog/tui-agent-selection'
import { newProfileSeededState } from './loading-store/profile-loading/new-profile-cohort-seeds'
import { closeTestStores, createStore, testState, writeDataFile } from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const savedProfile = (settings: Record<string, unknown>) => ({
  schemaVersion: 1,
  repos: [],
  worktreeMeta: {},
  settings,
  ui: {},
  githubCache: { pr: {}, issue: {} },
  workspaceSession: {}
})

describe('Claude Agent Teams default disabled cohort', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-agent-teams-default-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('disables claude-agent-teams by default for new profiles and persists explicit opt-in', async () => {
    const fresh = createStore()
    expect(fresh.getSettings().disabledTuiAgents).toEqual(['claude-agent-teams'])
    expect(fresh.getSettings().claudeAgentTeamsDefaultDisabledMigrated).toBe(true)
    expect(newProfileSeededState().settings.disabledTuiAgents).toEqual(['claude-agent-teams'])
    expect(isTuiAgentEnabled('claude-agent-teams', DEFAULT_DISABLED_TUI_AGENTS)).toBe(false)
    expect(pickTuiAgent(null, ['claude-agent-teams'], DEFAULT_DISABLED_TUI_AGENTS)).toBeNull()

    await fresh.flushAsync()
    await closeTestStores()

    const reloaded = createStore()
    expect(reloaded.getSettings().disabledTuiAgents).toEqual(['claude-agent-teams'])

    reloaded.updateSettings(
      buildAgentAvailabilitySettingsUpdate(reloaded.getSettings(), 'claude-agent-teams', true)
    )
    expect(reloaded.getSettings().disabledTuiAgents).toEqual([])
    await reloaded.flushAsync()
    await closeTestStores()

    expect(createStore().getSettings().disabledTuiAgents).toEqual([])
  })

  it('keeps claude-agent-teams enabled for existing profiles that already migrated', () => {
    writeDataFile(
      savedProfile({
        disabledTuiAgents: [],
        claudeAgentTeamsDefaultDisabledMigrated: true
      })
    )

    const loaded = createStore()
    expect(loaded.getSettings().disabledTuiAgents).toEqual([])
    expect(loaded.getSettings().claudeAgentTeamsDefaultDisabledMigrated).toBe(true)
  })
})
