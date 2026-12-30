import '../../daemon/pty-subprocess/testing/mock-descendant-sweep'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { registerDaemonPtyAdapterHarness } from '../../daemon/providers/testing/daemon-pty-adapter-harness.test-fixture'
import { HistoryReader } from '../../daemon/history/restoration/history-reader'
import type { WslMoveDriverDeps } from './execution/wsl-move-driver-ports'
import {
  readWslMoveSleptScrollbackFromHistory,
  type WslMoveSleptScrollback
} from './terminal-state/wsl-move-slept-scrollback'

const CUTOVER = {
  migrationId: 'move-1',
  journalKey: 'ubuntu',
  startedAt: '2026-01-01T00:00:00.000Z',
  manifestSha256: 'sha',
  phase: 'prepared',
  manifest: { source: { distro: 'Ubuntu' }, payload: {} }
}

vi.mock('./execution/wsl-move-driver-plan', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  prepareWslMove: async () => ({
    host: { environmentId: 'env-1', name: 'Ubuntu', capabilities: [], catalog: {} },
    plan: { distro: 'Ubuntu', repoIds: [], folderWorkspaceIds: [], heldByHost: [], refused: [] },
    exported: {},
    scope: { workspaceIds: ['repo::/w'], workspaceKeys: new Set() },
    blockers: []
  })
}))
vi.mock('./execution/wsl-move-driver-journal', () => ({ journalSleptWslMove: async () => CUTOVER }))
vi.mock('./cutover-recovery/wsl-move-cutover-journal', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  writeWslMoveCutover: () => {},
  removeWslMoveCutover: () => {}
}))
vi.mock('./cutover-recovery/wsl-move-reset', () => ({
  resetWslMoveToZero: async () => ({ outcome: 'reset' })
}))
const sent = vi.hoisted((): { texts: string[] } => ({ texts: [] }))
vi.mock('./execution/wsl-move-driver-transfer', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  stageWslMove: async (_deps: unknown, _host: unknown, cutover: unknown) => cutover,
  collectWslMoveBlobs: async (...args: [unknown, unknown, unknown, WslMoveSleptScrollback]) => {
    sent.texts = [...args[3].buffers.values()].map(({ path }) => readFileSync(path, 'utf8'))
    throw new Error('sent')
  }
}))

const { moveProjectsToWslHost } = await import('./wsl-move-driver')
const harness = registerDaemonPtyAdapterHarness('orca-wsl-move-reopen-')
const size = { cols: 80, rows: 24, cwd: '/w' }

async function print(sessionId: string, text: string): Promise<void> {
  harness.subprocess.emitData(`${text}\r\n`)
  await vi.waitFor(async () => {
    expect((await harness.adapter.getBufferSnapshot(sessionId))?.data).toContain(text)
  })
}

it('moves the rows of a tab opened while the paused histories were read', async () => {
  const { adapter, options } = harness
  const sessionId = 'repo::/w@@one'
  const paneKey = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222'
  const pane = { paneKey, sessionId, workspaceId: 'repo::/w' }
  await adapter.spawn({ ...size, sessionId })
  await print(sessionId, 'before the pause')

  const quiet = { panes: [], chats: [], runningAutomationRunIds: [], activeDispatchIds: [] }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the run reads only these on this path.
  const deps = {
    userDataPath: options.historyPath,
    newMigrationId: () => 'move-1',
    checkDistro: async () => 'present',
    now: () => new Date(0),
    progress: () => {},
    resumePausedWorkspaces: () => {},
    sessionFocus: () => ({}),
    listPanes: () => [pane],
    gateInputs: async () => quiet,
    exportManifest: () => ({
      manifest: { manifestSha256: 'sha' },
      blockers: [],
      automationsToReenable: []
    }),
    sleptScrollback: async (
      ...[panes, distro]: Parameters<NonNullable<WslMoveDriverDeps['sleptScrollback']>>
    ) => {
      const slept = await readWslMoveSleptScrollbackFromHistory(
        new HistoryReader(options.historyPath),
        panes,
        distro,
        join(options.historyPath, '..', 'spool')
      )
      await adapter.spawn({ ...size, sessionId })
      await print(sessionId, 'after opening it again')
      return slept
    },
    quiesce: {
      sleepWorkspaces: async () => {
        await adapter.shutdown(sessionId, { keepHistory: true })
        return { failedWorktreeIds: [] }
      },
      livePtyIds: () => [],
      captureRestoreHints: async () => ({ hints: [] }),
      proveExited: async () => ({ verdict: 'exited' })
    }
  } as unknown as WslMoveDriverDeps

  await moveProjectsToWslHost(deps, { distro: 'Ubuntu' })

  expect(sent.texts).toHaveLength(1)
  expect(sent.texts[0]).toContain('before the pause')
  expect(sent.texts[0]).toContain('after opening it again')
})
