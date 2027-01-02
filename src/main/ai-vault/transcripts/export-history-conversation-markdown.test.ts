import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import SyncDatabase from '../../sqlite/sync-database'
import { readCodexGoneRunRollout } from '../../foreign-sqlite-readers/readers/codex-gone-run-rollout'
import { basename, join } from 'node:path'
import { writeCodexHistoryFixture } from '../../native-chat/agent-session-journal/history-import/codex-history-test-fixture'
import { readGuestCodexMarkdown } from '../scanners/opencode/reader-transport/read-guest-codex-markdown'
import { handleOpenCodeSqliteRequest } from '../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-dispatch'
import type { CodexMarkdownReadArgs } from '../scanners/opencode/reader-transport/session-scanner-opencode-sqlite-worker-protocol'
import { aiVaultSessionAt } from '#shared/ai-vault/session-display/ai-vault-session-test-fixture'
import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { parseWslUncPath, toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import {
  listAiVaultSessions,
  invalidateAiVaultSessionListCache,
  resetAiVaultSessionListCacheForTests
} from '../listing/cached-session-list'
import { exportHistoryConversationMarkdown } from './export-history-conversation-markdown'
import { matchesIndexedCodexRollout } from './codex-conversation-markdown'
import { readCodexGoneRunRolloutFromWorker } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'

vi.mock('../../foreign-sqlite-readers/foreign-sqlite-reader-spawn', () => ({
  readCodexGoneRunRolloutFromWorker: vi.fn()
}))

const home = String.raw`\\wsl.localhost\Ubuntu\home\me`
let running = true
let pages: AiVaultSession[] = []
let finishScan: (() => Promise<void>) | undefined
let account: string | undefined
let guestHome = home
vi.mock('../discovery/ai-vault-scan-roots', () => ({
  resetAiVaultSessionSourcesForTests() {},
  localAiVaultScanRoots: async () => ({
    codexSessionsDir: account && join(account, 'sessions'),
    wslHomeDirs: [guestHome, home.replace('Ubuntu', 'Debian')]
  }),
  resolveLocalAiVaultScanRoots: async () => ({
    roots: { wslHomeDirs: [...(running ? [home] : []), home.replace('Ubuntu', 'Debian')] },
    wslConfirmed: true
  })
}))
vi.mock('../scan-service/session-scanner-background', () => ({
  clearAiVaultBackgroundRestartCircuit() {},
  resetAiVaultScannerBackgroundForTests() {},
  scanAiVaultSessionsInBackground: async () => {
    const sessions = pages.filter((row) => running || !row.filePath.includes('Ubuntu'))
    await finishScan?.()
    return { sessions, scannedAt: '', issues: [] }
  }
}))
vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (original) => ({
  ...(await original<object>()),
  wslDistroForPath: (path: string) => parseWslUncPath(path)?.distro ?? null
}))
vi.mock('../../native-chat/transcript-discovery/native-chat-open-wake', () => ({
  wakeNativeChatTranscriptDistro: async (distro: string | null) => {
    if (distro === 'Ubuntu') {
      running = true
    }
  }
}))
vi.mock(
  '../scanners/opencode/reader-transport/session-scanner-opencode-wsl-client',
  async (original) => ({
    ...(await original<object>()),
    openCodeWslClient: async (distro: string) => ({
      conversationMarkdown: async (args: CodexMarkdownReadArgs) => {
        if (guestHome === home) {
          return toWindowsWslUncPath(args.filePath, distro)
        }
        const result = await handleOpenCodeSqliteRequest({ ...args, id: 1 }, readGuestCodexMarkdown)
        if (!result.ok) {
          throw new Error(result.error)
        }
        return result.value
      }
    })
  })
)
vi.mock('../scanners/opencode/reader-transport/opencode-wsl-runtime-preparation', () => ({
  waitForOpenCodeWslReader: async (distro: string) => ({
    distro,
    executable: '/bin/node',
    readerPath: '/reader'
  })
}))

afterEach(async () => {
  resetAiVaultSessionListCacheForTests()
  vi.mocked(readCodexGoneRunRolloutFromWorker).mockReset()
  vi.useRealTimers()
  finishScan = undefined
  running = true
  guestHome = home
  if (account) {
    await rm(account, { recursive: true, force: true })
  }
  account = undefined
})

it('matches the admitted indexed rollout with the owning filesystem case rules', () => {
  const root = String.raw`C:\me\sessions`
  const suffix = '2026/12/01/rollout-A.jsonl'
  const admitted = String.raw`C:\me\sessions\2026\12\01\rollout-a.jsonl`
  expect(matchesIndexedCodexRollout(root, suffix, admitted, 'win32')).toBe(true)
  expect(matchesIndexedCodexRollout(root, suffix, `${admitted}.zst`, 'win32')).toBe(true)
  expect(
    matchesIndexedCodexRollout(
      root,
      suffix,
      admitted.replace('sessions', 'archived_sessions'),
      'win32'
    )
  ).toBe(false)
  expect(
    matchesIndexedCodexRollout('/sessions', suffix, `/sessions/${suffix.toLowerCase()}`, 'linux')
  ).toBe(false)
})

it('refuses an indexed Codex export when the native thread moves during the read', async () => {
  account = await mkdtemp(join(tmpdir(), 'orca-md-account-'))
  const sessions = join(account, 'sessions')
  await mkdir(sessions)
  const sessionId = '01a17c81-30d1-72f0-b84e-002ddfe6fd47'
  const { filePath } = await writeCodexHistoryFixture(sessions, sessionId, ['native'])
  const row = {
    ...aiVaultSessionAt('/repo'),
    agent: 'codex' as const,
    codexHome: account,
    filePath,
    sessionId
  }
  pages = [row]
  vi.mocked(readCodexGoneRunRolloutFromWorker)
    .mockResolvedValueOnce({ status: 'found', suffix: basename(filePath) })
    .mockResolvedValueOnce({ status: 'found', suffix: '2026/12/02/next.jsonl' })
  await expect(exportHistoryConversationMarkdown(row)).rejects.toThrow(
    'The full conversation is unavailable.'
  )
})

it('refuses to guess a local thread page if its index is unreadable or missing', async () => {
  account = await mkdtemp(join(tmpdir(), 'orca-md-local-'))
  const sessions = join(account, 'sessions')
  await mkdir(sessions)
  const sessionId = '01a17c81-30d1-72f0-b84e-002ddfe6fd47'
  const { filePath } = await writeCodexHistoryFixture(sessions, sessionId, ['original'])
  const row = {
    ...aiVaultSessionAt('/repo'),
    agent: 'codex' as const,
    codexHome: account,
    filePath,
    sessionId
  }
  pages = [row]
  vi.mocked(readCodexGoneRunRolloutFromWorker).mockResolvedValue({ status: 'unsupported' })
  await expect(exportHistoryConversationMarkdown(row)).rejects.toThrow('unavailable')
  await writeCodexHistoryFixture(
    sessions,
    '01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb',
    ['another branch'],
    undefined,
    sessionId
  )
  vi.mocked(readCodexGoneRunRolloutFromWorker).mockResolvedValue({ status: 'absent' })
  await expect(exportHistoryConversationMarkdown(row)).rejects.toThrow('ambiguous')
})

it.skipIf(process.platform === 'win32')(
  'only exports the indexed archived rollout in the owning guest account',
  async () => {
    account = await mkdtemp(join(tmpdir(), 'orca-md-archive-'))
    guestHome = toWindowsWslUncPath(account, 'Ubuntu')
    const codexHome = join(account, '.codex')
    const archive = join(codexHome, 'archived_sessions')
    await mkdir(archive, { recursive: true })
    await mkdir(join(codexHome, 'sessions'))
    const sessionId = '01a17c81-30d1-72f0-b84e-002ddfe6fd47'
    const { filePath } = await writeCodexHistoryFixture(archive, sessionId, ['archived'])
    const row = {
      ...aiVaultSessionAt('/repo'),
      agent: 'codex' as const,
      sessionId,
      filePath: toWindowsWslUncPath(filePath, 'Ubuntu'),
      codexHome: toWindowsWslUncPath(codexHome, 'Ubuntu')
    }
    pages = [row]
    const db = new SyncDatabase(join(codexHome, 'state_5.sqlite'))
    try {
      db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)')
      db.prepare('INSERT INTO threads VALUES (?, ?)').run(sessionId, filePath)
      // Recovery still accepts only plain dated session rollouts.
      expect(
        await readCodexGoneRunRollout({
          codexHomePath: codexHome,
          sqliteHomeEnv: null,
          threadId: sessionId
        })
      ).toEqual({ status: 'unsupported' })
      expect(await exportHistoryConversationMarkdown(row)).toBe(
        '## User\n\narchived\n\n## Assistant\n\narchived answer'
      )
      const foreign = join(account, 'other', 'archived_sessions', basename(filePath))
      db.prepare('UPDATE threads SET rollout_path = ?').run(foreign)
      await expect(exportHistoryConversationMarkdown(row)).rejects.toThrow('unavailable')
    } finally {
      db.close()
    }
  }
)

it('keeps WSL stopped when deletion invalidates a scan an export is waiting on', async () => {
  const row = { ...aiVaultSessionAt('/repo'), filePath: `${home}\\deleted.jsonl` }
  pages = [row]
  const captured = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  finishScan = () => {
    captured.resolve()
    return release.promise
  }
  const copy = exportHistoryConversationMarkdown(row)
  await captured.promise
  invalidateAiVaultSessionListCache()
  pages = []
  running = false
  release.resolve()
  await expect(copy).rejects.toThrow('The full conversation is unavailable.')
  expect(running).toBe(false)
})

it('does not restore WSL wake permission when a scan finishes after deletion', async () => {
  const row = { ...aiVaultSessionAt('/repo'), filePath: `${home}\\deleted.jsonl` }
  pages = [row]
  await listAiVaultSessions()
  const captured = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>()
  finishScan = () => {
    captured.resolve()
    return release.promise
  }
  const late = listAiVaultSessions({ force: true })
  await captured.promise
  invalidateAiVaultSessionListCache()
  pages = []
  running = false
  release.resolve()
  expect((await late).sessions).toContainEqual(row)
  await expect(exportHistoryConversationMarkdown(row)).rejects.toThrow('unavailable')
  expect(running).toBe(false)
})

it.skipIf(process.platform === 'win32')(
  'exports a Windows UNC row through the owning guest reader with its inherited prefix',
  async () => {
    account = await mkdtemp(join(tmpdir(), 'orca-md-guest-'))
    guestHome = toWindowsWslUncPath(account, 'Ubuntu')
    const sessions = join(account, '.codex', 'sessions')
    await mkdir(sessions, { recursive: true })
    const sessionId = '01a17c81-30d1-72f0-b84e-002ddfe6fd47'
    const parent = await writeCodexHistoryFixture(
      sessions,
      '01a17c7f-6f58-7a73-b87a-a8702ff2da17',
      ['first']
    )
    const child = await writeCodexHistoryFixture(sessions, sessionId, ['last'], parent.position)
    const row = {
      ...aiVaultSessionAt('/repo'),
      agent: 'codex' as const,
      sessionId,
      filePath: toWindowsWslUncPath(child.filePath, 'Ubuntu'),
      codexHome: toWindowsWslUncPath(join(account, '.codex'), 'Ubuntu')
    }
    pages = [row]
    expect(await exportHistoryConversationMarkdown(row)).toBe(
      '## User\n\nfirst\n\n## Assistant\n\nfirst answer\n\n## User\n\nlast\n\n## Assistant\n\nlast answer'
    )
    await writeCodexHistoryFixture(
      sessions,
      '01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb',
      ['competing'],
      undefined,
      sessionId
    )
    await expect(exportHistoryConversationMarkdown(row)).rejects.toThrow('ambiguous')
    guestHome = guestHome.replace('Ubuntu', 'Fedora')
    await expect(exportHistoryConversationMarkdown(row)).rejects.toThrow('unavailable')
  }
)

it('reads the latest page from a fresh scan after waking the exact displayed WSL row', async () => {
  vi.useFakeTimers()
  const id = '01a2120a-2e07-7000-ac8c-1611ab34fa49'
  const page = (day: string, suffix: string): AiVaultSession => {
    const filePath = `${home}\\.codex\\sessions\\rollout-2026-12-${day}T00-00-00-${id}${suffix}.jsonl`
    return {
      ...aiVaultSessionAt('/repo'),
      id: filePath,
      filePath,
      sessionId: id,
      agent: 'codex',
      updatedAt: `2026-12-${day}T00:00:00Z`
    }
  }
  const root = page('01', ''),
    anchor = page('02', '_01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb'),
    revert = page('03', '_01a24f34-b902-7b40-8dd4-1b544fa779a2')
  pages = [anchor]
  await listAiVaultSessions({ limit: 1 })
  await vi.advanceTimersByTimeAsync(61_000)
  running = false
  await expect(
    exportHistoryConversationMarkdown({ ...anchor, sessionId: 'wrong' })
  ).rejects.toThrow('unavailable')
  expect(running).toBe(false)
  pages = [root, anchor]
  expect(await exportHistoryConversationMarkdown(anchor)).toBe(anchor.filePath)
  const other = {
    ...revert,
    filePath: revert.filePath.replace('Ubuntu', 'Debian'),
    updatedAt: '2026-12-04T00:00:00Z'
  }
  pages = [other, root, anchor, revert]
  expect(await exportHistoryConversationMarkdown(anchor)).toBe(revert.filePath)
  expect(await exportHistoryConversationMarkdown(root)).toBe(revert.filePath)
  running = false
  expect(await exportHistoryConversationMarkdown(other)).toBe(other.filePath)
  expect(await exportHistoryConversationMarkdown(anchor)).toBe(revert.filePath)
})
