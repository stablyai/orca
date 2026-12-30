// A moved chat's file checkpoints and rewinds stay in the folder it runs in, whatever its drive letter names.
import { execFileSync } from 'node:child_process'
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../../../shared/secure-storage/windows-security-addon.test-fixture'
import { migrateJournalDomainSchema } from '../../../native-chat/agent-session-journal/database/journal-domain-schema'
import { readJournalSqlDatabase } from '../../../native-chat/agent-session-journal/chat-reads/journal-sql-database-read'
import { applyJournalWriterEffect } from '../../../native-chat/agent-session-journal/journal-writer-effects'
import { createStructuredAgentSessionRewindCheckpoints } from '../../../native-chat/checkpoints/rewind-checkpoint-host'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  MOVED_REPO,
  seedRecordedWslMove
} from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { wslMovedChatFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-drive-refresh'
import { wslMovedChatCheckpointFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import type * as CleanDiscovery from '../../../native-chat/checkpoints/git/git-checkpoint-clean-discovery'
import type * as FolderTarget from '../../../native-chat/checkpoints/rewind-checkpoint-folder-target'
import * as driveKinds from '../../../wsl/filesystem/drive-letter-kinds'
import { lastKnownWslMappedDrives } from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { resolveAgentSessionLaunchDirectory } from '../../agent-session/launch/agent-session-launch-directory'

installRealWorkerThreadChildProcesses()

// Runs right before the search for new files, when tracked files are already back.
const search = vi.hoisted(() => ({ before: async (): Promise<void> => {} }))
vi.mock(
  '../../../native-chat/checkpoints/git/git-checkpoint-clean-discovery',
  async (importOriginal) => {
    const actual = await importOriginal<typeof CleanDiscovery>()
    const discoverCleanTargetsPreservingLfs: typeof actual.discoverCleanTargetsPreservingLfs =
      async (input) => {
        await search.before()
        return actual.discoverCleanTargetsPreservingLfs(input)
      }
    return { ...actual, discoverCleanTargetsPreservingLfs }
  }
)
// As on Windows: only a folder on a letter is asked about.
vi.mock(
  '../../../native-chat/checkpoints/rewind-checkpoint-folder-target',
  async (importOriginal) => ({
    ...(await importOriginal<typeof FolderTarget>()),
    readRewindCheckpointFolderTarget: async (cwd: string) =>
      path.basename(cwd) === 'letter' ? connected.Z || null : undefined
  })
)

const powershell = vi.hoisted(() => ({ run: async (): Promise<string | null> => null }))
vi.mock('../../../wsl/filesystem/drive-letter-kinds', async (importOriginal) => {
  const actual = await importOriginal<typeof driveKinds>()
  const classifyDriveLetters: typeof driveKinds.classifyDriveLetters = (letters, _deps, ...rest) =>
    actual.classifyDriveLetters(letters, { run: () => powershell.run(), now: Date.now }, ...rest)
  return { ...actual, classifyDriveLetters }
})

const UBUNTU = '\\\\wsl.localhost\\Ubuntu\\home\\dev'
const ON_LETTER = 'Z:\\repo-1'
const ON_SHARE = `${UBUNTU}\\repo-1`
/** What this logon has at each letter: a share, '' for nothing, null when Windows can't name it. */
let connected: Record<string, string | null> = {}
const powershellFails = async () => null
const ITEM = agentJournalSubmissionKey('message-1')

const cleanups: (() => unknown)[] = []
beforeEach(() => {
  driveKinds.clearDriveLetterKindsForTest()
  connected = {}
  search.before = async () => {}
  setWindowsSecurityForTests({
    ...createFakeWindowsSecurity(),
    driveConnectionsAsync: async (letters) =>
      [...letters].map((letter) => connected[letter] ?? null)
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  resetWindowsSecurityLoadForTests()
  vi.restoreAllMocks()
})

type Host = ReturnType<Parameters<typeof createStructuredAgentSessionRewindCheckpoints>[0]>

/** Temp folders stand in for the chat's distro (`own`) and for a copy the letter now leads to. */
async function movedChat() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-moved-rewind-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const [own, other, letter] = ['own', 'other', 'letter'].map((name) => path.join(root, name))
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: own
    })
  await mkdir(own)
  await writeFile(path.join(own, 'file.txt'), 'before\n')
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'initial')
  await symlink(own, letter, 'junction')
  const onDisk = (folder: string) => (folder === ON_SHARE ? own : letter)
  const asWindows = (folder: string) => (folder === own ? ON_SHARE : ON_LETTER)

  const seeded = await seedRecordedWslMove(
    { ...MOVED_REPO, path: ON_LETTER },
    { mappedDrives: [{ letter: 'Z', share: UBUNTU }] }
  )
  // The answer an earlier session saved.
  lastKnownWslMappedDrives.set('Z', { share: UBUNTU, at: 0 })
  cleanups.push(seeded.cleanup, () => void lastKnownWslMappedDrives.delete('Z'))
  const db = new Database(':memory:')
  cleanups.push(() => db.close())
  migrateJournalDomainSchema(db)

  const workspaceId = `repo-1::${ON_LETTER}`
  const record = agentSessionRecordFixture({
    sessionId: 'chat',
    location: { workspaceId, wslDistro: null }
  })
  const folder = async () => wslMovedChatFolder({ getRepos: () => [] }, workspaceId) ?? ON_LETTER
  const checkpointFolder: NonNullable<Host['deps']['checkpointFolder']> = (location, at) => {
    const resolved = wslMovedChatCheckpointFolder(location, asWindows(at))
    return resolved && onDisk(resolved)
  }
  const wiring: Pick<Host['deps'], 'checkpointFolder'> = { checkpointFolder }
  const deps = {
    ...wiring,
    store: { getRecord: () => record },
    agents: {
      registration: () => ({ definition: { capabilities: { rewind: true } }, adapter: {} })
    },
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    resolveWorkspacePath: async () => onDisk(await folder()),
    journalDatabase: {
      readOnly: false,
      isClosed: false,
      readers: {
        database: async (request: Parameters<typeof readJournalSqlDatabase>[1]) =>
          readJournalSqlDatabase(db, request)
      },
      effects: async (effects: Parameters<typeof applyJournalWriterEffect>[2][]) =>
        effects.map((effect) => applyJournalWriterEffect(db, '', effect))
    }
  }
  const host = { deps, sessions: new Map(), runtimeState: {}, now: () => 1 }
  const checkpoints = createStructuredAgentSessionRewindCheckpoints(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: with no other chat open, checkpoints read only these members.
    () => host as unknown as Host
  )
  return {
    deps,
    folder,
    checkpoints,
    resume: () =>
      resolveAgentSessionLaunchDirectory(
        { store: { pinLaunchDirectory: vi.fn() }, resolveWorkspacePath: folder },
        record
      ),
    /** The letter leads to a copy of the repository, checkpoints included, that someone works in. */
    remapLetter: async () => {
      await cp(own, other, { recursive: true })
      await writeFile(path.join(other, 'file.txt'), 'other work\n')
      await writeFile(path.join(other, 'new.txt'), 'other work\n')
      await rm(letter)
      await symlink(other, letter, 'junction')
    },
    agentEdits: () => writeFile(path.join(own, 'file.txt'), 'agent edit\n'),
    agentAddsFile: () => writeFile(path.join(own, 'added.txt'), 'agent file\n'),
    ownNames: async () => (await readdir(own)).toSorted(),
    ownFile: () => readFile(path.join(own, 'file.txt'), 'utf8'),
    otherFiles: async () => ({
      file: await readFile(path.join(other, 'file.txt'), 'utf8'),
      names: (await readdir(other)).toSorted()
    })
  }
}

const OTHER_UNTOUCHED = { file: 'other work\n', names: ['.git', 'file.txt', 'new.txt'] }

it.each([
  ['the same share', UBUNTU, powershellFails, ON_LETTER],
  ['another distro', '\\\\wsl.localhost\\Debian\\home\\dev', powershellFails, ON_SHARE],
  ['a local disk', 'D:\\', powershellFails, ON_SHARE],
  ['a drive Windows cannot name', null, async () => 'Z|Network|', ON_SHARE],
  ['no drive', '', async () => 'Z|NoRootDirectory|', ON_SHARE],
  ['no drive, only its saved share', '', async () => `Z||${UBUNTU}`, ON_SHARE],
  ['nothing: PowerShell errors', null, () => Promise.reject(new Error('powershell')), ON_SHARE],
  ['nothing: PowerShell times out', null, powershellFails, ON_SHARE]
])(
  'checkpoints and rewinds where the chat runs when Z: names %s',
  async (_state, z, run, runsIn) => {
    const chat = await movedChat()
    connected = { Z: z }
    powershell.run = run
    if (z !== UBUNTU) {
      await chat.remapLetter()
    }
    await expect(chat.resume()).resolves.toBe(runsIn)
    await expect(chat.folder()).resolves.toBe(runsIn)

    await chat.checkpoints.captureTurnBaseline('chat', 'message-1')
    await chat.agentEdits()
    if (z === UBUNTU) {
      await chat.remapLetter()
    }
    await expect(chat.checkpoints.restoreForRewind('chat', ITEM, 'operation-1')).resolves.toEqual({
      ok: true
    })
    await expect(chat.ownFile()).resolves.toBe('before\n')
    await expect(chat.otherFiles()).resolves.toEqual(OTHER_UNTOUCHED)
  }
)

it('restores the whole chat folder when its letter moves during the restore', async () => {
  const chat = await movedChat()
  connected = { Z: UBUNTU }
  await expect(chat.resume()).resolves.toBe(ON_LETTER)
  await chat.checkpoints.captureTurnBaseline('chat', 'message-1')
  await chat.agentEdits()
  await chat.agentAddsFile()
  search.before = async () => {
    search.before = async () => {}
    connected = { Z: '\\\\wsl.localhost\\Debian\\home\\dev' }
    await chat.remapLetter()
  }
  await expect(chat.checkpoints.restoreForRewind('chat', ITEM, 'operation-1')).resolves.toEqual({
    ok: true
  })
  await expect(chat.ownFile()).resolves.toBe('before\n')
  await expect(chat.ownNames()).resolves.toEqual(['.git', 'file.txt'])
  // Copied before the clean-up, so the added file is in it, and must stay.
  await expect(chat.otherFiles()).resolves.toEqual({
    file: 'other work\n',
    names: ['.git', 'added.txt', 'file.txt', 'new.txt']
  })
})

it('reads through the letter only while Windows names it, whatever PowerShell fails for', async () => {
  const chat = await movedChat()
  connected = { Z: UBUNTU, Y: null }
  powershell.run = powershellFails
  await driveKinds.classifyDriveLetters(['Y'])
  await expect(chat.resume()).resolves.toBe(ON_LETTER)
  await driveKinds.classifyDriveLetters(['Y'], undefined, 0)
  await expect(chat.folder()).resolves.toBe(ON_LETTER)

  // PowerShell is backing off, so nothing else can name Z:.
  connected = { Z: null }
  await expect(chat.resume()).resolves.toBe(ON_SHARE)
  await expect(chat.folder()).resolves.toBe(ON_SHARE)
})

it('refuses to restore a checkpoint taken through the letter before the move', async () => {
  const chat = await movedChat()
  connected = { Z: UBUNTU }
  await chat.resume()
  const { checkpointFolder } = chat.deps
  chat.deps.checkpointFolder = (_location, folder) => folder
  await chat.checkpoints.captureTurnBaseline('chat', 'message-1')
  await expect(chat.checkpoints.preflightRestoreForRewind('chat', ITEM)).resolves.toBeNull()
  chat.deps.checkpointFolder = checkpointFolder
  await chat.remapLetter()
  // Refused for good, not "try again", even while Windows can't say where Z: leads.
  connected = { Z: null }

  await expect(chat.checkpoints.preflightRestoreForRewind('chat', ITEM)).resolves.toBe(
    'checkpoint-unavailable'
  )
  await expect(chat.checkpoints.restoreForRewind('chat', ITEM, 'operation-1')).resolves.toEqual({
    ok: false,
    reason: 'checkpoint-unavailable'
  })
  await expect(chat.otherFiles()).resolves.toEqual(OTHER_UNTOUCHED)
})
