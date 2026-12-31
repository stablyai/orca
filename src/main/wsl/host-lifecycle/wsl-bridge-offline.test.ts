import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DistroGate from '../discovery/wsl-background-distro-gate'

// The one WSL probe every gated read asks (a `wsl --list --running` behind a cache). The offline
// decision must come before it, so these tests count it.
const probe = vi.hoisted(() => vi.fn(async (): Promise<'running' | 'stopped'> => 'running'))
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroGate>()),
  readWslDistroRunningState: probe
}))
vi.mock('@orca/process-host/wsl-distro-allowlist', () => ({ assertWslDistroAllowed: vi.fn() }))
const isDaemonSessionProvenLive = vi.hoisted(() => vi.fn(async () => false))
vi.mock('../../runtime/terminal/stop/terminal-update-admission', () => ({
  isDaemonSessionProvenLive
}))

const { assertWslUncPathRunning, blockedWslDistroForPath, guardWslUncPathAccess } =
  await import('../filesystem/wsl-unc-access-gate')
const { resolveCommand } =
  await import('../../git/command-runner/host-routing/wsl-command-resolution')
const { assertWorkspaceAcceptsNewPty } = await import('../../pty/host-env/spawn-cwd')
const {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  runAsWslBridgeMove,
  setWslBridgeOfflineProjectRoots,
  WslBridgeOfflineError,
  wslBridgeOffline,
  wslBridgeOfflineDistroOfPath,
  wslBridgeOfflineProjectRoots
} = await import('./wsl-bridge-offline')

const { onWslBridgeBackOnline } = await import('./wsl-bridge-back-online')
const { runAsWslUserAct } = await import('../discovery/wsl-user-act-scope')
const { MOVED_REPO, seedRecordedWslMove, loadNoWslMoves } =
  await import('../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding')
const { loadWslMappedDriveStartup } = await import('../filesystem/wsl-mapped-drive-startup')
const { runAsWslMovedChat } = await import('./wsl-moved-chat-scope')
const { createStructuredAgentSessionRewindCheckpoints } =
  await import('../../native-chat/checkpoints/rewind-checkpoint-host')
const { rewindCheckpointsAsMovedChat } =
  await import('../../native-chat/checkpoints/rewind-checkpoint-moved-chat')
const { agentSessionRecordFixture } =
  await import('../../native-chat/testing/agent-session-record-test-fixture')
const { default: Database } = await import('../../sqlite/sync-database')
const { migrateJournalDomainSchema } =
  await import('../../native-chat/agent-session-journal/database/journal-domain-schema')
const { readJournalSqlDatabase } =
  await import('../../native-chat/agent-session-journal/chat-reads/journal-sql-database-read')
const { applyJournalWriterEffect } =
  await import('../../native-chat/agent-session-journal/journal-writer-effects')

const REPO = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\app'
const WORKTREE = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\workspaces\\app-feature'
const CODEX_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\.codex'
const catalog = {
  getRepos: () => [
    { id: 'r1', path: REPO },
    { id: 'ssh', path: '\\\\wsl.localhost\\Ubuntu\\srv\\ssh', connectionId: 'target-1' }
  ],
  getFolderWorkspaces: () => [{ folderPath: '\\\\wsl.localhost\\Debian\\notes' }],
  getAllWorktreeMeta: () => ({ [`r1::${WORKTREE}`]: {}, 'ssh::\\\\wsl.localhost\\Ubuntu\\x': {} })
}

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

/** Runs what follows wsl.exe's own options. */
const FAKE_WSL = `#!/bin/sh
while [ "$1" != "--exec" ] && [ $# -gt 0 ]; do shift; done
shift
exec "$@"
`

/** Git, gh (PR refresh) and glab all resolve their wsl.exe command here before any spawn. */
const gitIn = (cwd: string) => resolveCommand('git', ['status'], cwd)

describe('the offline end state for leftover bridge projects', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    setWslBridgeOfflineProjectRoots(() => wslBridgeOfflineProjectRoots(catalog))
    isDaemonSessionProvenLive.mockResolvedValue(false)
    probe.mockClear()
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    resetWslBridgeOfflineForTests()
  })

  it('can only turn off mid-run: once a read is off, a later yes never brings it back', () => {
    let allowed = true
    noteWslBridgeOffline(true, () => allowed)
    expect(wslBridgeOffline()).toBe(true)
    allowed = false
    expect(wslBridgeOffline()).toBe(false)
    allowed = true
    expect(wslBridgeOffline()).toBe(false)
  })

  it('retries what it refused without the user act that noticed offline had ended', async () => {
    let allowed = true
    noteWslBridgeOffline(true, () => allowed)
    probe.mockResolvedValue('stopped')
    const retry = Promise.withResolvers<unknown>()
    const stopListening = onWslBridgeBackOnline(() =>
      retry.resolve(blockedWslDistroForPath(WORKTREE))
    )
    allowed = false
    await runAsWslUserAct('Ubuntu', async () => {
      wslBridgeOffline()
      expect(await retry.promise).toMatchObject({ distro: 'Ubuntu' })
    })
    stopListening()
    probe.mockResolvedValue('running')
  })

  describe('gate on', () => {
    beforeEach(() => noteWslBridgeOffline(true))

    it('the chokepoint answers offline before any WSL probe, user act or not', async () => {
      await expect(blockedWslDistroForPath(`${REPO}\\src`)).resolves.toEqual({
        distro: 'Ubuntu',
        drive: false,
        state: 'offline'
      })
      await expect(assertWslUncPathRunning(WORKTREE)).rejects.toBeInstanceOf(WslBridgeOfflineError)
      const access = vi.fn(async () => 'read')
      await expect(guardWslUncPathAccess(REPO, access)).rejects.toBeInstanceOf(
        WslBridgeOfflineError
      )
      // A click can't lift it: the bridge is gone, not stopped.
      await expect(guardWslUncPathAccess(REPO, access, { wake: true })).rejects.toBeInstanceOf(
        WslBridgeOfflineError
      )
      expect(access).not.toHaveBeenCalled()
      expect(probe).not.toHaveBeenCalled()
    })

    // A stand-in wsl.exe runs the distro's commands here, so the whole Git runner is the real one.
    it.skipIf(platform.value === 'win32')(
      "takes a moved project's chat checkpoint in its old folder, and opens no other project",
      async () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-moved-offline-')))
        const uncOf = (folder: string) =>
          `\\\\wsl.localhost\\Ubuntu${join(root, folder).replaceAll('/', '\\')}`
        const git = (folder: string, ...args: string[]) =>
          execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], {
            cwd: join(root, folder),
            encoding: 'utf8'
          })
        for (const folder of ['moved', 'unmoved']) {
          mkdirSync(join(root, folder))
          git(folder, 'init', '-q')
          git(folder, 'commit', '-q', '--allow-empty', '-m', 'initial')
        }
        const checkpointsIn = (folder: string) =>
          git(folder, 'for-each-ref', '--format=%(refname)', 'refs/orca').trim()
        writeFileSync(join(root, windowsSystem32Binary('wsl.exe')), FAKE_WSL)
        chmodSync(join(root, windowsSystem32Binary('wsl.exe')), 0o755)
        vi.stubEnv('PATH', `${root}:${process.env.PATH}`)
        const db = new Database(':memory:')
        const move = await seedRecordedWslMove({ ...MOVED_REPO, path: uncOf('moved') })
        const clock = vi.spyOn(performance, 'now')
        try {
          const rows = { 'repo-1': uncOf('moved'), r1: uncOf('unmoved') }
          await (
            await loadWslMappedDriveStartup(move.userDataPath)
          )({
            getRepos: () =>
              Object.entries(rows).map(([id, path]) => ({
                id,
                path,
                displayName: id,
                badgeColor: 'gray',
                addedAt: 0
              })),
            getFolderWorkspaces: () => [],
            getAllWorktreeMeta: () => ({}),
            getWorkspaceSession: () => ({})
          })
          migrateJournalDomainSchema(db)
          const chats = Object.entries(rows).map(([id, path]) =>
            agentSessionRecordFixture({
              sessionId: id,
              location: { workspaceId: `${id}::${path}`, wslDistro: null }
            })
          )
          const getRecord = (id: string) => chats.find((chat) => chat.sessionId === id) ?? null
          const host = {
            deps: {
              checkpointFolder: (_location: unknown, folder: string) => folder,
              store: { getRecord },
              agents: { registration: () => ({ definition: { capabilities: { rewind: true } } }) },
              logger: { info: () => {}, warn: () => {}, error: () => {} },
              resolveWorkspacePath: async (id: string) => id.split('::')[1],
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
            },
            sessions: new Map(),
            runtimeState: {},
            now: () => 1
          }
          const checkpoints = rewindCheckpointsAsMovedChat(
            createStructuredAgentSessionRewindCheckpoints(
              () =>
                // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a capture with no other chat open reads only these members.
                host as unknown as ReturnType<
                  Parameters<typeof createStructuredAgentSessionRewindCheckpoints>[0]
                >
            ),
            getRecord
          )
          // On a slow computer the capture's time limit would leave no checkpoint.
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
          await checkpoints.captureTurnBaseline('r1', 'message-1')
          await checkpoints.captureTurnBaseline('repo-1', 'message-1')
          vi.useRealTimers()
          expect(checkpointsIn('moved')).toMatch(/^refs\/orca\/\S+$/)
          expect(checkpointsIn('unmoved')).toBe('')

          const { location } = chats[0]
          expect(() => gitIn(rows['repo-1'])).toThrow(WslBridgeOfflineError)
          await runAsWslMovedChat(location, async () => {
            // Work that outlives the chat's call keeps its limits.
            await new Promise((resolve) => setTimeout(resolve, 0))
            expect(() => gitIn(rows['repo-1'])).not.toThrow()
            expect(() => gitIn(rows.r1)).toThrow(WslBridgeOfflineError)
            loadNoWslMoves()()
            clock.mockReturnValue(performance.now() + 60_000)
            expect(() => gitIn(rows['repo-1'])).toThrow(WslBridgeOfflineError)
          })
        } finally {
          vi.useRealTimers()
          clock.mockRestore()
          vi.unstubAllEnvs()
          move.cleanup()
          db.close()
          rmSync(root, { recursive: true, force: true })
        }
      }
    )

    it('lets a session the daemon still runs reattach, so its processes are not orphaned', async () => {
      isDaemonSessionProvenLive.mockResolvedValue(true)
      await expect(
        Promise.resolve(assertWorkspaceAcceptsNewPty(undefined, `r1::${REPO}`, 'live', REPO))
      ).resolves.toEqual({ elseRefuse: expect.any(WslBridgeOfflineError) })
    })

    it('lets the move read the project it is moving, and only inside the move', async () => {
      await expect(runAsWslBridgeMove(async () => gitIn(REPO).wsl?.distro)).resolves.toBe('Ubuntu')
      expect(() => gitIn(REPO)).toThrow(WslBridgeOfflineError)
    })

    it('covers local projects only, never other distro paths such as an agent home', () => {
      expect(wslBridgeOfflineDistroOfPath(CODEX_HOME)).toBeNull()
      expect(() => gitIn(CODEX_HOME)).not.toThrow()
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Ubuntu\\srv\\ssh')).toBeNull()
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Ubuntu\\home\\dev\\app2')).toBeNull()
      // A Windows drive seen through the distro is covered only as a saved project.
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\src')).toBeNull()
      expect(wslBridgeOfflineDistroOfPath('\\\\wsl.localhost\\Debian\\notes\\a.md')).toBe('Debian')
    })
  })
})
