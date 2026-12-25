import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getHistorySessionDirName } from '../../../daemon/history/storage/history-paths'
import { flushPendingSessionTreeRemovals } from '../../../daemon/history/storage/terminal-history-session-tombstone'
import { movedPaneHistorySessionId } from '../../../persistence/migrating-orcad-catalog/terminal-history/orcad-terminal-history-installer'
import { installParkedTabHistory } from './parked-pane-history-installer'

const TAB_ID = 'tab-alt-only'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_LEAF_ID = '22222222-2222-4222-8222-222222222222'
const ALT_ONLY_SNAPSHOT = '\x1b[?1049h\x1b[HClaude fullscreen frame\x1b[?25l'

describe('parked pane history installer alternate-screen snapshots', () => {
  let tempDir: string
  let historyRoot: string
  let sessionId: string
  let destDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-parked-alt-'))
    historyRoot = join(tempDir, 'terminal-history')
    sessionId = movedPaneHistorySessionId('wt', makePaneKey(TAB_ID, LEAF_ID))
    destDir = join(historyRoot, getHistorySessionDirName(sessionId))
  })

  afterEach(async () => {
    await flushPendingSessionTreeRemovals()
    rmSync(tempDir, { recursive: true, force: true })
  })

  function sessionWithInline(inline: string): WorkspaceSessionState {
    return {
      ...getDefaultWorkspaceSession(),
      terminalLayoutsByTabId: {
        [TAB_ID]: {
          root: { type: 'leaf', leafId: LEAF_ID },
          activeLeafId: LEAF_ID,
          expandedLeafId: null
        }
      },
      localOnlyScrollbackByTabId: { [TAB_ID]: { [LEAF_ID]: inline } }
    }
  }

  function install(inline: string): ReturnType<typeof installParkedTabHistory> {
    return installParkedTabHistory({
      historyRoot,
      worktreeId: 'wt',
      tabId: TAB_ID,
      leafId: LEAF_ID,
      session: sessionWithInline(inline),
      resolveLocalCwd: async () => join(tempDir, 'repo'),
      readRefPaths: () => []
    })
  }

  function seedStaleDestination(
    scrollback = ALT_ONLY_SNAPSHOT,
    extraFile?: [string, string]
  ): void {
    mkdirSync(destDir, { recursive: true })
    writeFileSync(
      join(destDir, 'meta.json'),
      JSON.stringify({
        cwd: join(tempDir, 'repo'),
        cols: 80,
        rows: 24,
        startedAt: new Date(1000).toISOString(),
        endedAt: null,
        exitCode: null
      })
    )
    writeFileSync(join(destDir, 'scrollback.bin'), scrollback)
    if (extraFile) {
      writeFileSync(join(destDir, extraFile[0]), extraFile[1])
    }
  }

  it('never publishes an alt-screen-only snapshot, on the first start or a retry', async () => {
    expect((await install(ALT_ONLY_SNAPSHOT)).size).toBe(0)
    expect((await install(ALT_ONLY_SNAPSHOT)).size).toBe(0)
    expect(readdirSync(historyRoot)).toEqual([])
  })

  it('replaces an alt-screen-only destination left behind by an earlier failed install', async () => {
    seedStaleDestination()

    const installed = await install('after-wedge line\r\n')

    expect(installed.get(LEAF_ID)).toBe(sessionId)
    expect(readFileSync(join(destDir, 'scrollback.bin'), 'utf8')).toContain('after-wedge line')
  })

  it('clears an alt-screen-only destination even when the ref snapshot is gone', async () => {
    seedStaleDestination()
    const session = sessionWithInline('')
    session.localOnlyScrollbackByTabId = {}
    session.terminalLayoutsByTabId[TAB_ID].scrollbackRefsByLeafId = { [LEAF_ID]: 'missing-ref' }

    const installed = await installParkedTabHistory({
      historyRoot,
      worktreeId: 'wt',
      tabId: TAB_ID,
      leafId: LEAF_ID,
      session,
      resolveLocalCwd: async () => join(tempDir, 'repo'),
      readRefPaths: () => [join(tempDir, 'missing.bin')]
    })

    expect(installed.size).toBe(0)
    expect(existsSync(destDir)).toBe(false)
  })

  it('still refuses a destination that holds another history file', async () => {
    seedStaleDestination(ALT_ONLY_SNAPSHOT, ['output.log', 'kept-output'])

    await expect(install('after-wedge line\r\n')).rejects.toThrow(
      'parked_pane_history_not_restorable'
    )
    expect(readFileSync(join(destDir, 'output.log'), 'utf8')).toBe('kept-output')
  })

  it('keeps a destination whose output continued after leaving the alternate screen', async () => {
    const realOutput = '\x1b[?1049h\x1b[?1049hframe\x1b[?1049lreal output\r\n'
    seedStaleDestination(realOutput)

    await expect(install(ALT_ONLY_SNAPSHOT)).rejects.toThrow('parked_pane_history_not_restorable')
    expect(readFileSync(join(destDir, 'scrollback.bin'), 'utf8')).toBe(realOutput)
  })

  it("still refuses a start while a closed pane's history is unusable, as a save would drop its record", async () => {
    seedStaleDestination(ALT_ONLY_SNAPSHOT, ['output.log', 'kept-output'])
    const session = sessionWithInline('closed pane output\r\n')
    session.terminalLayoutsByTabId[TAB_ID].root = { type: 'leaf', leafId: OTHER_LEAF_ID }

    await expect(
      installParkedTabHistory({
        historyRoot,
        worktreeId: 'wt',
        tabId: TAB_ID,
        leafId: OTHER_LEAF_ID,
        session,
        resolveLocalCwd: async () => join(tempDir, 'repo'),
        readRefPaths: () => []
      })
    ).rejects.toThrow('parked_pane_history_not_restorable')
  })
})
