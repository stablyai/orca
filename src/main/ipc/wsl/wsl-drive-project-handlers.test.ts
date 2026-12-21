import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  optedIn: true,
  noWsl: false,
  classify: vi.fn(async (): Promise<unknown[]> => []),
  repair: vi.fn(async () => ({ outcome: 'repaired', repaired: 1 }))
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) =>
      state.handlers.set(channel, listener),
    removeHandler: (channel: string) => state.handlers.delete(channel)
  }
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  wslHostsOptedIn: () => state.optedIn
}))
vi.mock('./wsl-drive-unc-conversion-handlers', () => ({
  registerWslDriveUncConversionHandlers: () => undefined
}))
vi.mock('../../wsl/filesystem/wsl-drive-project-worktree-repair', () => ({
  repairWslDriveProjectWorktrees: state.repair
}))
// This session's classifier named N: another machine's share, which the saved answers keep as null.
vi.mock('../../wsl/filesystem/drive-letter-kinds', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  classifyDriveLetters: state.classify,
  settledDriveLetterKinds: () => [{ letter: 'N', share: '\\\\nas\\projects' }]
}))

vi.mock('../../wsl/filesystem/wsl-mapped-drive-verification', () => ({
  noWslForMappedDrives: () => state.noWsl
}))

import { registerWslDriveProjectHandlers } from './wsl-drive-project-handlers'
import { seedWslMappedDriveAnswers } from '../../wsl/filesystem/wsl-mapped-drive-last-known'

const store = {
  getSettings: () => ({}),
  getProjects: () => [],
  getRepos: () => []
}
const repair = (target?: string) =>
  state.handlers.get('wslDriveProject:repairWorktrees')!(
    {},
    { projectId: 'p', repoId: 'r', ...(target ? { target } : {}) }
  )

describe('the Windows-drive Repair IPC gate', () => {
  const platform = process.platform
  beforeEach(() => {
    state.optedIn = true
    state.repair.mockClear()
    Object.defineProperty(process, 'platform', { value: 'win32' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration reads only these store methods
    registerWslDriveProjectHandlers(store as never, {} as never)
  })
  afterAll(() => Object.defineProperty(process, 'platform', { value: platform }))

  it('needs WSL hosts on for the default target', async () => {
    state.optedIn = false
    await expect(repair()).rejects.toThrow('wsl_drive_project_unavailable')
    await expect(repair('windows-git')).rejects.toThrow('wsl_drive_project_unavailable')
    expect(state.repair).not.toHaveBeenCalled()
  })

  it('lets the windows target repair with WSL hosts off, on Windows only', async () => {
    state.optedIn = false
    await expect(repair('windows')).resolves.toEqual({ outcome: 'repaired', repaired: 1 })
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    await expect(repair('windows')).rejects.toThrow('wsl_drive_project_unavailable')
  })
})

describe('the mapped-drives IPC', () => {
  const platform = process.platform
  afterAll(() => Object.defineProperty(process, 'platform', { value: platform }))

  it("prefers the classifier's answer, so a NAS drive keeps its share for the runtime ask", async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    seedWslMappedDriveAnswers([{ letter: 'N', share: null, at: 1, lookup: 'read' }])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration reads only these store methods
    registerWslDriveProjectHandlers(store as never, {} as never)
    const answers = await state.handlers.get('wslDriveProject:mappedDrives')!({}, ['N'])
    expect(answers).toEqual([{ letter: 'N', share: '\\\\nas\\projects' }])
  })

  // STA-25539: a right-click on a D: workspace launched the PowerShell classifier without WSL.
  it('runs no classifier for an unanswered letter on a machine without WSL', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration reads only these store methods
    registerWslDriveProjectHandlers(store as never, {} as never)
    const ask = () => state.handlers.get('wslDriveProject:mappedDrives')!({}, ['D'])
    state.classify.mockClear()
    state.noWsl = true
    // Answered as a Windows drive, so a WSL-runtime project there gets its "Use Windows" card.
    expect(await ask()).toContainEqual({ letter: 'D', share: null })
    expect(state.classify).not.toHaveBeenCalled()
    state.noWsl = false
    await ask()
    expect(state.classify).toHaveBeenCalledWith(['D'])
  })

  it('asked for known answers only, never starts a classification for an unanswered letter', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration reads only these store methods
    registerWslDriveProjectHandlers(store as never, {} as never)
    state.classify.mockClear()
    const answers = await state.handlers.get('wslDriveProject:mappedDrives')!({}, ['W'], {
      knownOnly: true
    })
    expect(answers).not.toContainEqual(expect.objectContaining({ letter: 'W' }))
    expect(state.classify).not.toHaveBeenCalled()
  })
})

describe('acknowledging "runs on Windows" notices', () => {
  it('removes only the acknowledged ids from what main holds now', () => {
    let saved: readonly string[] = ['shown', 'queued-meanwhile']
    const noticeStore = {
      getSettings: () => ({ wslRuntimeRetiredNoticeRepoIds: saved }),
      updateSettings: vi.fn((updates: { wslRuntimeRetiredNoticeRepoIds: readonly string[] }) => {
        saved = updates.wslRuntimeRetiredNoticeRepoIds
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ack reads and writes only settings
    registerWslDriveProjectHandlers(noticeStore as never, {} as never)
    state.handlers.get('wslDriveProject:ackRetiredNotices')!({}, ['shown'])
    expect(saved).toEqual(['queued-meanwhile'])
    expect(noticeStore.updateSettings).toHaveBeenCalledWith(
      { wslRuntimeRetiredNoticeRepoIds: ['queued-meanwhile'] },
      { notifyListeners: true }
    )
  })
})
