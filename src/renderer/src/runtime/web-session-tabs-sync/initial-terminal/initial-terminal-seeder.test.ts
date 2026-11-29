import { beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '../../../store/index'
import { noteUserWorkspaceSwitch } from '@/lib/workspace/activation/workspace-switch-user-act'
import { takeServerWorkspaceUserOpen } from './empty-server-workspace-default-surface'
import { createInitialTerminalSeeder } from './initial-terminal-seeder'
import {
  ENV,
  WT,
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import type { SessionTabsStreamEvent } from '../state'

const emptyFrame: SessionTabsStreamEvent = { type: 'snapshot', ...makeSnapshot([]) }

describe('reseeding a server workspace the user emptied', () => {
  beforeEach(() => {
    resetWebSessionTabsSyncTestState()
    useAppStore.setState({ tabsByWorktree: { [WT]: [] } })
  })

  it('reseeds on the first host answer after the user opens it', () => {
    noteUserWorkspaceSwitch(WT)
    expect(createInitialTerminalSeeder(ENV, WT).decide(emptyFrame, true)).toBe(true)
  })

  it('does not reseed on a later frame, so closing the last terminal sticks', () => {
    noteUserWorkspaceSwitch(WT)
    expect(createInitialTerminalSeeder(ENV, WT).decide(emptyFrame, false)).toBe(false)
  })

  it('does not reseed once a seeder has consumed the open', () => {
    noteUserWorkspaceSwitch(WT)
    expect(takeServerWorkspaceUserOpen(WT)).toBe(true)
    expect(createInitialTerminalSeeder(ENV, WT).decide(emptyFrame, true)).toBe(false)
  })

  it('leaves it empty without a user open', () => {
    expect(createInitialTerminalSeeder(ENV, WT).decide(emptyFrame, true)).toBe(false)
  })
})
