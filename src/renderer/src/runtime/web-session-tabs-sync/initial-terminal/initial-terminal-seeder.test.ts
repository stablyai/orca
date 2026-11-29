import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '../../../store/index'
import { noteUserWorkspaceSwitch } from '@/lib/workspace/activation/workspace-switch-user-act'
import { createInitialTerminalSeeder } from './initial-terminal-seeder'
import {
  ENV,
  WT,
  resetWebSessionTabsSyncTestState
} from '../testing/web-session-tabs-sync.test-fixture'
import type { SessionTabsStreamEvent } from '../state'

const mocks = vi.hoisted(() => ({
  bootstrap: vi.fn(async () => true),
  openChat: vi.fn<(id: string, seedShell: () => boolean) => { primaryTabId: null } | null>(() => ({
    primaryTabId: null
  }))
}))

vi.mock('./web-runtime-initial-terminal-bootstrap-dispatch', () => ({
  dispatchWebRuntimeInitialTerminalBootstrap: mocks.bootstrap
}))
// Mocked edge: the host-routed chat launch; detection is already loaded.
vi.mock('@/lib/workspace/activation/initial-surface/empty-workspace-default-agent-chat', () => ({
  emptyWorkspaceDefaultChatAwaitsDetection: () => false,
  loadEmptyWorkspaceDefaultChatDetection: async () => {},
  openDefaultAgentChatInEmptyWorkspace: mocks.openChat
}))

const emptyFrame = {
  type: 'snapshot',
  worktree: WT,
  tabs: [],
  publicationEpoch: 'e',
  snapshotKind: 'authoritative'
} as unknown as SessionTabsStreamEvent

describe('server workspace initial surface', () => {
  beforeEach(() => {
    resetWebSessionTabsSyncTestState()
    mocks.bootstrap.mockClear()
    mocks.openChat.mockClear()
    useAppStore.setState({ tabsByWorktree: {} })
  })

  it('opens the default chat, not a terminal, for a user-opened empty workspace', async () => {
    noteUserWorkspaceSwitch(WT)
    const seeder = createInitialTerminalSeeder(ENV, WT)
    expect(seeder.decide(emptyFrame, true)).toBe(true)
    await seeder.seed()
    expect(mocks.openChat).toHaveBeenCalledTimes(1)
    expect(mocks.bootstrap).not.toHaveBeenCalled()
  })

  it('falls back to a terminal when no chat opens', async () => {
    noteUserWorkspaceSwitch(WT)
    mocks.openChat.mockReturnValueOnce(null)
    const seeder = createInitialTerminalSeeder(ENV, WT)
    await seeder.seed()
    expect(mocks.bootstrap).toHaveBeenCalledTimes(1)
  })

  it('reseeds an emptied workspace once per user open', async () => {
    useAppStore.setState({ tabsByWorktree: { [WT]: [] } })
    noteUserWorkspaceSwitch(WT)
    const seeder = createInitialTerminalSeeder(ENV, WT)
    expect(seeder.decide(emptyFrame, true)).toBe(true)
    await seeder.seed()
    expect(seeder.decide(emptyFrame, false)).toBe(false)
    expect(mocks.openChat).toHaveBeenCalledTimes(1)
  })

  it('leaves an emptied workspace empty without a user open', () => {
    useAppStore.setState({ tabsByWorktree: { [WT]: [] } })
    expect(createInitialTerminalSeeder(ENV, WT).decide(emptyFrame, true)).toBe(false)
  })

  it('still opens a terminal for a never-initialized workspace without a user open', async () => {
    const seeder = createInitialTerminalSeeder(ENV, WT)
    expect(seeder.decide(emptyFrame, true)).toBe(true)
    await seeder.seed()
    expect(mocks.openChat).not.toHaveBeenCalled()
    expect(mocks.bootstrap).toHaveBeenCalledTimes(1)
  })

  it('keeps a workspace the user just emptied empty on a later frame', () => {
    useAppStore.setState({ tabsByWorktree: { [WT]: [] } })
    noteUserWorkspaceSwitch(WT)
    expect(createInitialTerminalSeeder(ENV, WT).decide(emptyFrame, false)).toBe(false)
  })
})
