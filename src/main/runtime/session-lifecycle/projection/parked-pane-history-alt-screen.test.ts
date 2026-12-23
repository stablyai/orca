import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { HistoryReader } from '../../../daemon/history/restoration/history-reader'
import { getHistorySessionDirName } from '../../../daemon/history/storage/history-paths'
import { getTerminalHistoryQuarantineOwnerDir } from '../../../daemon/history/storage/terminal-history-recovery-quarantine'
import {
  cancelPendingSessionTreeRemovalRetries,
  flushPendingSessionTreeRemovals
} from '../../../daemon/history/storage/terminal-history-session-tombstone'
import { paneHistorySessionId } from '../../../persistence/migrating-orcad-catalog/terminal-history/orcad-terminal-history-installer'
import { installParkedTabHistory } from './parked-pane-history-installer'

const TAB_ID = 'tab-alt-only'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const ALT_ONLY = '\x1b[?1049h\x1b[HClaude fullscreen\x1b[?25l'

describe('parked pane history installer alternate-screen invariants', () => {
  let tempDir: string
  let historyRoot: string
  let sessionIdA: string
  let destDirA: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-parked-alt-'))
    historyRoot = join(tempDir, 'terminal-history')
    sessionIdA = paneHistorySessionId('wt', makePaneKey(TAB_ID, LEAF_A))
    destDirA = join(historyRoot, getHistorySessionDirName(sessionIdA))
  })

  afterEach(async () => {
    cancelPendingSessionTreeRemovalRetries()
    await flushPendingSessionTreeRemovals()
    rmSync(tempDir, { recursive: true, force: true })
  })

  function seedLegacyAltDir(dir: string, extra?: [string, string]): void {
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'meta.json'),
      JSON.stringify({
        cwd: join(tempDir, 'repo'),
        cols: 80,
        rows: 24,
        startedAt: new Date(1000).toISOString(),
        endedAt: null,
        exitCode: null
      })
    )
    writeFileSync(join(dir, 'scrollback.bin'), ALT_ONLY)
    if (extra) {
      writeFileSync(join(dir, extra[0]), extra[1])
    }
  }

  function makeSingleLeafSession(opts: { inline?: string; ref?: string }): WorkspaceSessionState {
    return {
      ...getDefaultWorkspaceSession(),
      terminalLayoutsByTabId: {
        [TAB_ID]: {
          root: { type: 'leaf', leafId: LEAF_A },
          activeLeafId: LEAF_A,
          expandedLeafId: null,
          ...(opts.ref ? { scrollbackRefsByLeafId: { [LEAF_A]: opts.ref } } : {})
        }
      },
      ...(opts.inline !== undefined
        ? { localOnlyScrollbackByTabId: { [TAB_ID]: { [LEAF_A]: opts.inline } } }
        : {})
    }
  }

  it('skips alt-screen-only snapshots without wedging the destination or blocking a restorable split sibling', async () => {
    const altRefPath = join(tempDir, 'alt-only.bin')
    writeFileSync(altRefPath, ALT_ONLY)
    const session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      terminalLayoutsByTabId: {
        [TAB_ID]: {
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', leafId: LEAF_A },
            second: { type: 'leaf', leafId: LEAF_B }
          },
          activeLeafId: LEAF_A,
          expandedLeafId: null,
          scrollbackRefsByLeafId: { [LEAF_A]: 'alt-ref' }
        }
      },
      localOnlyScrollbackByTabId: { [TAB_ID]: { [LEAF_B]: 'normal-sibling-line\r\n' } }
    }

    const installed = await installParkedTabHistory({
      historyRoot,
      worktreeId: 'wt',
      tabId: TAB_ID,
      session,
      resolveLocalCwd: async () => join(tempDir, 'repo'),
      readRefPaths: () => [altRefPath]
    })

    const sessionIdB = paneHistorySessionId('wt', makePaneKey(TAB_ID, LEAF_B))
    expect(installed.has(LEAF_A)).toBe(false)
    expect(existsSync(destDirA)).toBe(false)
    expect(installed.get(LEAF_B)).toBe(sessionIdB)
    expect(
      (await new HistoryReader(historyRoot).detectColdRestore(sessionIdB))?.snapshotAnsi
    ).toContain('normal-sibling-line')
  })

  it('replaces a stale alt-screen-only legacy dir without deleting quarantined recovery bundles or non-legacy dirs', async () => {
    seedLegacyAltDir(destDirA)
    const quarantineDir = join(getTerminalHistoryQuarantineOwnerDir(historyRoot, sessionIdA), 'q-1')
    mkdirSync(quarantineDir, { recursive: true })
    writeFileSync(join(quarantineDir, '.unreadable-recovery'), 'keep')

    const installed = await installParkedTabHistory({
      historyRoot,
      worktreeId: 'wt',
      tabId: TAB_ID,
      session: makeSingleLeafSession({ inline: 'recovered-normal-line\r\n' }),
      resolveLocalCwd: async () => join(tempDir, 'repo'),
      readRefPaths: () => []
    })

    expect(installed.get(LEAF_A)).toBe(sessionIdA)
    expect(
      (await new HistoryReader(historyRoot).detectColdRestore(sessionIdA))?.snapshotAnsi
    ).toContain('recovered-normal-line')
    expect(readFileSync(join(quarantineDir, '.unreadable-recovery'), 'utf8')).toBe('keep')

    rmSync(destDirA, { recursive: true, force: true })
    seedLegacyAltDir(destDirA, ['output.log', 'kept-output'])
    await expect(
      installParkedTabHistory({
        historyRoot,
        worktreeId: 'wt',
        tabId: TAB_ID,
        session: makeSingleLeafSession({ inline: 'should-not-overwrite\r\n' }),
        resolveLocalCwd: async () => join(tempDir, 'repo'),
        readRefPaths: () => []
      })
    ).rejects.toThrow('parked_pane_history_not_restorable')
    expect(readFileSync(join(destDirA, 'output.log'), 'utf8')).toBe('kept-output')
  })
})
