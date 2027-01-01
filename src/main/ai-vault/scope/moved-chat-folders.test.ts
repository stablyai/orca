import { afterEach, expect, it, vi } from 'vitest'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { aiVaultSessionAt } from '#shared/ai-vault/session-display/ai-vault-session-test-fixture'
import type { MovingDistroWorktree } from '../../wsl/filesystem/distro-worktree-move/distro-worktree-move-journal'
import { chatFoldersOf, withMovedChatFolders } from './moved-chat-folders'

afterEach(() => vi.useRealTimers())

const BEFORE = '2026-12-01T00:00:00.000Z'
const MOVED = '2026-12-02T00:00:00.000Z'
const AFTER = '2026-12-03T00:00:00.000Z'

const worktree = (name: string, keepsSavedState?: true): MovingDistroWorktree => ({
  repoIds: ['repo'],
  repoPath: 'D:\\repo',
  entry: `D:\\repo\\.git\\worktrees\\${name}`,
  oldPath: `/home/ada/${name}`,
  targetPath: `D:\\work\\${name}`,
  targetInDistro: `/mnt/d/work/${name}`,
  onlyInOldFolder: { names: [], total: 0 },
  branch: null,
  commit: '',
  ...(keepsSavedState ? { keepsSavedState } : {})
})
const MOVE = {
  movedAt: Date.parse(MOVED),
  folders: chatFoldersOf({
    version: 1,
    migrationId: 'move',
    profileId: 'default',
    projectId: 'project',
    distro: 'Ubuntu',
    worktrees: [worktree('app'), worktree('app/kept', true)],
    stayed: ['/home/ada/app/stayed'],
    phase: 'finished',
    worktreeIds: [],
    rewrittenStores: [],
    createdAt: MOVED
  })
}

const chat = (cwd: string, more: Partial<AiVaultSession> = {}): AiVaultSession => ({
  ...aiVaultSessionAt(cwd),
  filePath: '\\\\wsl.localhost\\Ubuntu\\home\\ada\\.claude\\chat.jsonl',
  createdAt: BEFORE,
  updatedAt: BEFORE,
  sessionId: 'chat',
  // As the scanners store it on Windows, also for a chat of a distro.
  resumeCommand: `cmd /d /s /c "cd /d ""${cwd}"" && claude --resume ""chat"""`,
  ...more
})
const movedTo = async (session: AiVaultSession, newFolderExists = true) =>
  (
    await withMovedChatFolders(
      [session],
      [MOVE],
      (row) => row,
      async () => newFolderExists
    )
  )[0].movedTo

it('names the new folder of a chat that ended before its folder moved', async () => {
  await expect(movedTo(chat('/home/ada/app/src'))).resolves.toEqual({
    cwd: 'D:\\work\\app\\src',
    cwdInDistro: '/mnt/d/work/app/src',
    resumeCommand: "cd '/mnt/d/work/app/src' && claude --resume 'chat'"
  })
})

it('tells Codex to stay in the new folder, not to ask for the saved one', async () => {
  const codexHome = '\\\\wsl.localhost\\Ubuntu\\home\\ada\\.codex-a'
  await expect(movedTo(chat('/home/ada/app', { agent: 'codex', codexHome }))).resolves.toEqual({
    cwd: 'D:\\work\\app',
    cwdInDistro: '/mnt/d/work/app',
    resumeCommand:
      "cd '/mnt/d/work/app' && CODEX_HOME='/home/ada/.codex-a' codex resume -c tui.resume_cwd=current 'chat'"
  })
})

it('never sends a chat to the new folder when it went on in the old one or the new one is gone', async () => {
  await expect(movedTo(chat('/home/ada/app', { updatedAt: AFTER }))).resolves.toBeNull()
  await expect(movedTo(chat('/home/ada/app'), false)).resolves.toBeNull()
  await expect(
    movedTo(chat('/home/ada/app', { updatedAt: AFTER, latestCwd: '/mnt/d/work/app2' }))
  ).resolves.toBeNull()
  await expect(
    movedTo(chat('/home/ada/app', { updatedAt: AFTER, latestCwd: '/mnt/d/work/app/src' }))
  ).resolves.toMatchObject({ cwd: 'D:\\work\\app' })
})

it('knows the new folder again however the agent that went on there named it', async () => {
  const wentOnIn = (latestCwd: string) =>
    movedTo(chat('/home/ada/app', { updatedAt: AFTER, latestCwd }))
  for (const folder of [
    'D:\\work\\app',
    'd:/Work/App/src',
    '\\\\wsl.localhost\\ubuntu\\mnt\\d\\work\\app'
  ]) {
    await expect(wentOnIn(folder)).resolves.toMatchObject({ cwd: 'D:\\work\\app' })
  }
  for (const folder of [
    'D:\\work\\app2',
    '\\\\wsl.localhost\\Debian\\mnt\\d\\work\\app',
    '\\\\wsl.localhost\\Ubuntu\\home\\ada\\app'
  ]) {
    await expect(wentOnIn(folder)).resolves.toBeNull()
  }
})

it('leaves chats of folders that did not move alone', async () => {
  for (const session of [
    chat('/home/ada/app2'),
    chat('/home/ada/app/stayed/src'),
    chat('/home/ada/app/kept'),
    chat('/home/ada/app', { filePath: '\\\\wsl.localhost\\Debian\\home\\ada\\chat.jsonl' }),
    chat('/home/ada/app', { createdAt: AFTER, updatedAt: AFTER })
  ]) {
    await expect(movedTo(session)).resolves.toBeUndefined()
  }
})

it('asks about a later page of a Codex thread, which may be older than its page', async () => {
  const laterPage =
    'rollout-2026-12-03T00-00-00-019a0000-0000-7000-8000-000000000001_019a0000-0000-7000-8000-000000000002.jsonl'
  const page = (cwd: string): AiVaultSession =>
    chat(cwd, {
      agent: 'codex',
      createdAt: AFTER,
      updatedAt: AFTER,
      filePath: `\\\\wsl.localhost\\Ubuntu\\home\\ada\\.codex\\sessions\\${laterPage}`
    })
  await expect(movedTo(page('/home/ada/app/src'))).resolves.toBeNull()
  await expect(movedTo(page('/mnt/d/work/app'))).resolves.toBeUndefined()
})

it('never has more than one file call hanging on a drive that does not answer', async () => {
  vi.useFakeTimers()
  const answer = Promise.withResolvers<boolean>()
  const isFolder = vi.fn(() => answer.promise)
  const rows = ['a', 'b', 'c'].map((name) => chat(`/home/ada/app/${name}`))
  const list = async () =>
    (await withMovedChatFolders(rows, [MOVE], (row) => row, isFolder)).map(
      (row) => row.movedTo?.cwd
    )
  const listed = Promise.all([list(), list()])
  await vi.advanceTimersByTimeAsync(10_000)
  const asks = [undefined, undefined, undefined]
  await expect(listed).resolves.toEqual([asks, asks])
  await list()
  expect(isFolder).toHaveBeenCalledTimes(1)

  answer.resolve(true)
  await vi.advanceTimersByTimeAsync(0)
  await expect(list()).resolves.toEqual(['a', 'b', 'c'].map((name) => `D:\\work\\app\\${name}`))
})
