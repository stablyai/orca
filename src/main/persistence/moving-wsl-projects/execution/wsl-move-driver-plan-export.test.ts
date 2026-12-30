import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import {
  orcadMigrationManifestBlobs,
  withOrcadMigrationAutomationRunHistory
} from '#shared/orcad-migration/orcad-migration-automation-run-history'
import { advertisedOrcadMigrationBlobCapabilities } from '#shared/orcad-migration/orcad-migration-blob-transfer'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import type { WslMoveRequest } from '#shared/wsl-move/wsl-move-driver-types'
import { collectOrcadMigrationSourceDormantState } from '../../migrating-orcad-catalog/source/dormancy/orcad-source-dormant-state'
import {
  type TerminalScrollbackSnapshotStorage,
  writeTerminalScrollbackSnapshotSync
} from '../../../pty/scrollback/terminal-scrollback-snapshots'
import { HistoryReader } from '../../../daemon/history/restoration/history-reader'
import { getHistorySessionDirName } from '../../../daemon/history/storage/history-paths'
import {
  encodeLogBatch,
  encodeLogHeader
} from '../../../daemon/history/storage/terminal-history-log'
import { newTerminalHistoryMeta } from '../../../daemon/history/storage/terminal-history-metadata'
import {
  listWslMoveSleptSessionPanes,
  readWslMoveSleptScrollbackFromHistory
} from '../terminal-state/wsl-move-slept-scrollback'
import type { WslMovePlan } from '../manifest-scope/wsl-move-delta-plan'
import type { WslMoveDriveWorkspaces } from '../manifest-scope/wsl-move-drive-workspaces'
import { exportWslMoveManifest } from '../manifest-scope/wsl-move-manifest-export'
import type { WslMoveDriverDeps, WslMoveHost } from './wsl-move-driver-ports'
import { exportRequestOf } from './wsl-move-driver-plan-export'
import { exportWslMoveWithReadableHistory } from './wsl-move-driver-unreadable-history'
import { workspacesThatMustTravel } from '../manifest-scope/wsl-move-workspace-must-travel'

const LEAF = '11111111-1111-4111-8111-111111111111'
const OTHER_LEAF = LEAF.replace(/^1+/, '22222222')
const root = (id: string) => `\\\\wsl.localhost\\Ubuntu\\home\\dev\\${id}`

/** The real exporter over saved state holding these projects. */
function setup(
  ids: string[],
  folderIds: string[] = [],
  storage?: TerminalScrollbackSnapshotStorage,
  historyDir?: string
) {
  const state: PersistedState = getDefaultPersistedState('/home/dev')
  state.repos = ids.map((id) => ({
    id,
    path: root(id),
    displayName: `${id} name`,
    badgeColor: '#000',
    addedAt: 0
  }))
  state.projectGroups = [
    {
      id: 'g1',
      name: 'g1',
      parentPath: null,
      parentGroupId: null,
      createdFrom: 'manual',
      tabOrder: 0,
      isCollapsed: false,
      color: null,
      createdAt: 0,
      updatedAt: 0
    }
  ]
  state.folderWorkspaces = folderIds.map((id) => ({
    id,
    projectGroupId: 'g1',
    name: `${id} name`,
    folderPath: root(id),
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0
  }))
  const exportManifest = vi.fn<WslMoveDriverDeps['exportManifest']>((request) =>
    exportWslMoveManifest(
      {
        getRepos: () => state.repos,
        getSettings: () => state.settings,
        getFolderWorkspaces: () => state.folderWorkspaces,
        getProjectGroups: () => state.projectGroups,
        parts: {
          orcadSourceExport: {
            inspectOrcadMigrationSourceDormantState: (source, catalog, environmentId, scrollback) =>
              collectOrcadMigrationSourceDormantState(
                state,
                source,
                catalog,
                storage,
                environmentId,
                scrollback
              )
          }
        }
      },
      request
    )
  )
  const plan: WslMovePlan = {
    distro: 'Ubuntu',
    journalKey: 'wsl:ubuntu',
    generation: 1,
    repoIds: ids,
    folderWorkspaceIds: folderIds,
    changed: [],
    removed: [],
    heldByHost: [],
    refused: []
  }
  const capabilities: string[] = []
  const hostCapabilities: readonly string[] = capabilities
  const run = (
    planned: Partial<WslMovePlan> = {},
    request: Partial<WslMoveRequest> = {},
    driveWorkspaces: WslMoveDriveWorkspaces = new Map(),
    vanished: Partial<WslMoveDriverDeps> = {}
  ) =>
    exportWslMoveWithReadableHistory(
      {
        quiesce: { wait: async () => {} },
        ...(historyDir
          ? {
              sleptScrollback: async (_live, distro, _migrationId, workspaceIds) =>
                readWslMoveSleptScrollbackFromHistory(
                  new HistoryReader(historyDir),
                  listWslMoveSleptSessionPanes(state.workspaceSession, workspaceIds),
                  distro,
                  join(historyDir, 'spool')
                )
            }
          : {}),
        ...vanished,
        exportManifest,
        crossProjectRows: () => ({
          automations: state.automations,
          runs: state.automationRuns,
          lineage: [{ child: `c::${root('c')}`, parent: `b::${root('b')}` }]
        }),
        readCatalog: () => ({ ...state, savedTabs: state.workspaceSession })
      },
      {
        plan: { ...plan, ...planned },
        driveWorkspaces,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the export reads only the host's id and capabilities.
        host: { environmentId: 'wsl:Ubuntu', capabilities: hostCapabilities } as WslMoveHost,
        migrationId: 'm1',
        startedAt: new Date(0),
        request: { distro: 'Ubuntu', ...request }
      }
    )
  return { state, exportManifest, run, capabilities }
}

/** `transferable: false` is one the host could never schedule, which blocks its project. */
function automation(id: string, repoId: string, transferable = true): Automation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a legacy saved automation.
  return {
    id,
    name: id,
    prompt: 'x',
    precheck: null,
    agentId: 'claude',
    projectId: repoId,
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: transferable ? 'local_host_service' : 'ssh_bridge',
    workspaceMode: 'existing',
    workspaceId: `${repoId}::${root(repoId)}`,
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY',
    dtstart: 0,
    enabled: false,
    nextRunAt: 0,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 1,
    createdAt: 0,
    updatedAt: 0
  } as unknown as Automation
}

function runIn(automationId: string, repoId: string): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a finished saved run.
  return {
    id: `${automationId}-run`,
    automationId,
    title: 'x',
    scheduledFor: 0,
    status: 'completed',
    trigger: 'scheduled',
    workspaceId: `${repoId}::${root(repoId)}`,
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 0,
    dispatchedAt: 0,
    createdAt: 0
  } as AutomationRun
}

/** A saved tab without the fields every build writes. */
function giveUnreadableTabs(state: PersistedState, id: string): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: broken on purpose.
  const tabs = [{ id: 'tab-1' }] as PersistedState['workspaceSession']['tabsByWorktree'][string]
  state.workspaceSession.tabsByWorktree[`${id}::${root(id)}`] = tabs
}

function makeHistoryDir(): string {
  const historyDir = mkdtempSync(join(tmpdir(), 'wsl-move-history-'))
  onTestFinished(() => rmSync(historyDir, { recursive: true, force: true }))
  vi.spyOn(console, 'info').mockImplementation(() => {})
  return historyDir
}

/** A tab with one pane and its daemon history; returns the pane's log. */
function saveTerminal(
  state: PersistedState,
  historyDir: string,
  id: string,
  workspaceId: string,
  leafId: string,
  history: 'whole' | 'damaged' = 'whole'
): string {
  const dir = join(historyDir, getHistorySessionDirName(`${id}-pty`))
  mkdirSync(dir)
  writeFileSync(
    join(dir, 'meta.json'),
    JSON.stringify(newTerminalHistoryMeta({ cwd: '/home/dev', cols: 80, rows: 24 }, null))
  )
  const log = Buffer.concat([
    encodeLogHeader(0),
    encodeLogBatch(1, [{ kind: 'output', data: 'work' }])
  ])
  const logPath = join(dir, 'output.log')
  writeFileSync(logPath, history === 'damaged' ? log.subarray(0, -2) : log)
  state.workspaceSession.tabsByWorktree[workspaceId] = [
    {
      id: `${id}-1`,
      ptyId: null,
      worktreeId: workspaceId,
      title: `${id} tab`,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    }
  ]
  state.workspaceSession.terminalLayoutsByTabId[`${id}-1`] = {
    root: { type: 'leaf', leafId },
    activeLeafId: leafId,
    expandedLeafId: null,
    ptyIdsByLeafId: { [leafId]: `${id}-pty` }
  }
  return logPath
}

describe('a planned move whose saved state can not all be exported', () => {
  beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}))
  afterEach(() => vi.restoreAllMocks())

  it('leaves out only the blocked projects, named with why, and signs exactly the rest', async () => {
    const { state, run } = setup(['a', 'b', 'c', 'd'], ['notes', 'loose'])
    state.folderWorkspaces[1].name = ''
    state.automations = [automation('nightly', 'b', false)]
    giveUnreadableTabs(state, 'd')
    const result = await run()
    expect(result).toMatchObject({
      plan: {
        repoIds: ['a', 'c'],
        folderWorkspaceIds: ['notes'],
        refused: [
          {
            kind: 'repo',
            id: 'b',
            reason: 'saved-state-blocked',
            details: [
              "1 automations can't move with this project yet.",
              "The host won't show which of its workspaces are nested with those in c name"
            ]
          },
          { kind: 'repo', id: 'd', reason: 'saved-state-blocked' },
          { kind: 'folder-workspace', id: 'loose', reason: 'saved-state-blocked' }
        ]
      },
      exported: {
        blockers: [],
        manifest: {
          payload: { repositories: [{ id: 'a' }, { id: 'c' }] },
          source: { scopeRepoIds: ['a', 'c'], scopeFolderWorkspaceIds: ['notes'] }
        }
      }
    })
  })

  it('journals no Windows-drive folder of a project it leaves out', async () => {
    const { state, run } = setup(['a', 'b'])
    state.automations = [automation('nightly', 'b', false)]
    const drive = { letter: 'C', share: '\\\\wsl.localhost\\Ubuntu\\mnt\\c' }
    const of = (id: string) => ({
      driveFolders: [{ ...drive, folder: `C:\\trees\\${id}` }],
      unmovedPaths: [`C:\\gone\\${id}`],
      settledPaths: []
    })
    const result = await run(
      {},
      {},
      new Map([
        ['a', of('a')],
        ['b', of('b')]
      ])
    )
    expect(result).toMatchObject({
      plan: {
        repoIds: ['a'],
        driveFolders: [{ ...drive, folder: 'C:\\trees\\a' }],
        unmovedPaths: ['C:\\gone\\a']
      }
    })
  })

  it('still moves two projects an automation ran in, beside a blocked one', async () => {
    const { state, run } = setup(['a', 'bad', 'b'])
    state.automations = [automation('nightly', 'a'), automation('broken', 'bad', false)]
    state.automationRuns = [runIn('nightly', 'b')]
    expect(await run()).toMatchObject({ plan: { repoIds: ['a', 'b'], refused: [{ id: 'bad' }] } })
  })

  it('leaves both when one of the two is blocked', async () => {
    const { state, run } = setup(['a', 'b', 'c'])
    state.automations = [automation('nightly', 'a'), automation('broken', 'b', false)]
    state.automationRuns = [runIn('nightly', 'b')]
    expect(await run()).toMatchObject({
      plan: {
        repoIds: ['c'],
        refused: [
          { id: 'a', reason: 'shared-automation-blocked' },
          { id: 'b', reason: 'shared-automation-blocked' }
        ]
      }
    })
  })

  it("moves a project beside a blocked one that names another machine's copy of it", async () => {
    const { state, run } = setup(['a', 'b'])
    const broken = automation('broken', 'b', false)
    broken.sourceContext = {
      kind: 'task-source',
      provider: 'github',
      projectId: 'a',
      hostId: 'ssh:box',
      repoId: 'a'
    }
    state.automations = [broken]
    state.automationRuns = [{ ...runIn('broken', 'b'), workspaceId: `ssh:box|a::${root('a')}` }]
    expect(await run()).toMatchObject({
      plan: { repoIds: ['a'], refused: [{ id: 'b', reason: 'saved-state-blocked' }] }
    })
  })

  it('moves one of two projects that only clash with each other', async () => {
    const { exportManifest, run } = setup(['a', 'b', 'c'])
    const real = exportManifest.getMockImplementation()!
    exportManifest.mockImplementation((request) => {
      if (request.repoIds.includes('a') && request.repoIds.includes('c')) {
        throw new Error('orcad_migration_path_rewrite_key_collision')
      }
      return real(request)
    })
    expect(await run()).toMatchObject({
      plan: { repoIds: ['a', 'b'], refused: [{ id: 'c', reason: 'saved-state-clash' }] }
    })
  })

  it('leaves a workspace nested under another machine with what to do about it', async () => {
    const { state, run } = setup(['a', 'b'])
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only the child keys.
    state.crossStoreLineageByChildKey = {
      [`worktree:b::${root('b')}`]: {}
    } as unknown as PersistedState['crossStoreLineageByChildKey']
    expect(await run()).toMatchObject({
      plan: {
        repoIds: ['a'],
        refused: [{ id: 'b', details: [expect.stringContaining('Remove its parent')] }]
      }
    })
  })

  it('says which folder on the host a left-out project is, mapped drives too', async () => {
    const { state, run } = setup(['a', 'b'], ['notes'])
    state.repos[1].path = 'W:\\home\\dev\\b'
    state.folderWorkspaces[0].name = ''
    state.automations = [automation('nightly', 'b', false)]
    const mappedDrives = [{ letter: 'W', share: '\\\\wsl.localhost\\Ubuntu' }]
    expect(await run({ mappedDrives })).toMatchObject({
      plan: {
        repoIds: ['a'],
        refused: [
          { id: 'b', hostPath: '/home/dev/b' },
          { id: 'notes', hostPath: '/home/dev/notes' }
        ]
      }
    })
  })

  it('says so when a project keeps too many names of removed workspaces', async () => {
    const { exportManifest, run } = setup(['a', 'b'])
    const real = exportManifest.getMockImplementation()!
    exportManifest.mockImplementation((request) => {
      if (request.repoIds.includes('b')) {
        throw new Error('orcad_migration_dormant_retired_names_over_limit')
      }
      return real(request)
    })
    expect(await run()).toMatchObject({
      plan: {
        repoIds: ['a'],
        refused: [{ id: 'b', details: [expect.stringContaining('more than the 2,048')] }]
      }
    })
  })

  it('blocks the first move as before when no project exports', async () => {
    const { exportManifest, run } = setup(['a', 'b'])
    exportManifest.mockImplementation(() => {
      throw new Error('orcad_migration_dormant_ui_routing_invalid')
    })
    await expect(run()).rejects.toThrow('orcad_migration_dormant_ui_routing_invalid')
  })

  it('names what stays when only blocked projects are left after an earlier move', async () => {
    const { state, run } = setup(['a'])
    giveUnreadableTabs(state, 'a')
    expect(await run({ supersedesMigrationId: 'm0' })).toMatchObject({
      outcome: 'refused',
      code: 'wsl_move_nothing_new',
      refused: [{ kind: 'repo', id: 'a', reason: 'saved-state-blocked' }]
    })
  })

  it('refuses a ticked project that is blocked by name, and moves none without it', async () => {
    const { state, run } = setup(['a', 'b'])
    state.automations = [automation('nightly', 'b', false)]
    expect(await run({}, { repoIds: ['a', 'b'] })).toEqual({
      outcome: 'refused',
      code: 'wsl_move_export_incomplete',
      exportReason: 'unsupported_rows',
      reasons: ["b name: 1 automations can't move with this project yet."]
    })
  })

  it('starts over when a project the preview showed moving is blocked at the start', async () => {
    const { state, run } = setup(['a', 'b'])
    giveUnreadableTabs(state, 'b')
    const previewMoving = { repoIds: ['a', 'b'], folderWorkspaceIds: [] }
    expect(await run({}, { previewMoving })).toEqual({
      outcome: 'refused',
      code: 'wsl_move_scope_changed'
    })
  })

  it('reads saved history once for a check, and afresh for the export the move sends', async () => {
    const snapshotRoot = mkdtempSync(join(tmpdir(), 'wsl-move-history-'))
    onTestFinished(() => rmSync(snapshotRoot, { recursive: true }))
    const { state, exportManifest, run } = setup(['a', 'b'], [], { snapshotRoot })
    const save = (buffer: string): string => {
      const ref = writeTerminalScrollbackSnapshotSync({
        tabId: 'a-1',
        leafId: LEAF,
        buffer,
        storage: { snapshotRoot }
      })
      return ref ?? expect.fail('the snapshot was not written')
    }
    const workspaceId = `a::${root('a')}`
    state.workspaceSession.tabsByWorktree[workspaceId] = [
      {
        id: 'a-1',
        ptyId: null,
        worktreeId: workspaceId,
        title: 'a',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 0
      }
    ]
    state.workspaceSession.terminalLayoutsByTabId['a-1'] = {
      root: { type: 'leaf', leafId: LEAF },
      activeLeafId: LEAF,
      expandedLeafId: null,
      scrollbackRefsByLeafId: { [LEAF]: save('old') }
    }
    state.automations = [automation('nightly', 'b', false)]
    const real = exportManifest.getMockImplementation()!
    exportManifest.mockImplementationOnce((request) => {
      const exported = real(request)
      save('rewritten')
      return exported
    })
    const checked = await run()
    if ('outcome' in checked) {
      return expect.fail(checked.code)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the export reads only the host's id.
    const host = { environmentId: 'wsl:Ubuntu' } as WslMoveHost
    const sent = exportManifest(exportRequestOf({ plan: checked.plan, host }, 'm1', new Date(0)))
    const historyBytes = ({ manifest }: typeof sent) =>
      manifest.payload.dormantState?.terminalScrollbackSnapshots?.map((entry) => entry.byteLength)
    expect(historyBytes(checked.exported)).toEqual([3])
    expect(historyBytes(sent)).toEqual([9])
  })

  it('leaves out only the projects with a damaged terminal history, and leaves their files alone', async () => {
    const historyDir = makeHistoryDir()
    // `b` and `late` clash, so only `b`'s staying lets `late` in, with a history of its own.
    const { state, run } = setup(['a', 'b', 'late'], ['notes'], undefined, historyDir)
    saveTerminal(state, historyDir, 'a', `a::${root('a')}`, LEAF)
    const files = [
      saveTerminal(state, historyDir, 'b', `b::${root('b')}`, OTHER_LEAF, 'damaged'),
      saveTerminal(state, historyDir, 'late', `late::${root('late')}`, OTHER_LEAF, 'damaged')
    ]
    const before = files.map((file) => readFileSync(file))
    saveTerminal(state, historyDir, 'notes', 'folder:notes', LEAF.replace(/^1+/, '33333333'))
    expect(await run()).toMatchObject({
      plan: {
        repoIds: ['a'],
        folderWorkspaceIds: ['notes'],
        refused: ['b', 'late'].map((id) => ({
          kind: 'repo',
          id,
          reason: 'saved-state-blocked',
          details: [
            `saved terminal history Orca could not fully read for the tab ${id}-1: close this tab, or open it if it is asleep, then check again`
          ]
        }))
      },
      exported: { blockers: [], manifest: { source: { scopeRepoIds: ['a'] } } }
    })
    files.forEach((file, index) => {
      expect(readFileSync(file).equals(before[index])).toBe(true)
    })
    expect(await run({ repoIds: ['a', 'b'] }, { repoIds: ['a', 'b'] })).toMatchObject({
      outcome: 'refused',
      code: 'wsl_move_export_incomplete',
      exportReason: 'history_unreadable'
    })
  })

  it('starts what the preview showed when a damaged history let a clashing project in', async () => {
    const historyDir = makeHistoryDir()
    const { state, run } = setup(['a', 'b', 'late'], [], undefined, historyDir)
    saveTerminal(state, historyDir, 'b', `b::${root('b')}`, OTHER_LEAF, 'damaged')
    const log = saveTerminal(state, historyDir, 'late', `late::${root('late')}`, OTHER_LEAF)
    const shown = { plan: { repoIds: ['a', 'late'], refused: [{ id: 'b' }] } }
    expect(await run()).toMatchObject(shown)
    const previewMoving = { repoIds: ['a', 'late'], folderWorkspaceIds: [] }
    expect(await run({}, { previewMoving })).toMatchObject(shown)

    writeFileSync(log, readFileSync(log).subarray(0, -2))
    expect(await run({}, { previewMoving })).toEqual({
      outcome: 'refused',
      code: 'wsl_move_scope_changed'
    })
  })

  it('checks terminal history too when only leaving vanished workspaces makes the move fit', async () => {
    const historyDir = makeHistoryDir()
    const { state, run } = setup(['a', 'b'], [], undefined, historyDir)
    const saved = Array.from({ length: 12 }, (_, index) => `a::${root(`trees\\w${index}`)}`)
    for (const worktreeId of saved) {
      state.worktreeMeta[worktreeId] = {
        displayName: worktreeId,
        comment: 'n'.repeat(64_000),
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        isArchived: false
      } satisfies PersistedState['worktreeMeta'][string]
    }
    saveTerminal(state, historyDir, 'a', `a::${root('a')}`, LEAF)
    saveTerminal(state, historyDir, 'b', `b::${root('b')}`, OTHER_LEAF, 'damaged')
    const result = await run({}, {}, new Map(), {
      driveWorkspaces: {
        savedWorktreeIds: () => saved,
        guestWorktrees: async () => ({ worktrees: [], mounts: new Map<string, string>() }),
        windowsFolderExists: async () => true
      },
      workspacesThatMustTravel: () => () => false,
      foldersAbsent: async (_id, _distro, paths) => new Set(paths)
    })
    expect(result).toMatchObject({
      plan: { repoIds: ['a'], refused: [{ id: 'b', reason: 'saved-state-blocked' }] },
      exported: { blockers: [] }
    })
    expect('plan' in result && result.plan.unmovedPaths).toHaveLength(12)
  })

  it('refuses the whole move over its terminal history limit', async () => {
    const { state, run } = setup(['a', 'b'])
    for (const id of ['a', 'b']) {
      const workspaceId = `${id}::${root(id)}`
      const tabIds = Array.from({ length: 300 }, (_, index) => `${id}-${index}`)
      state.workspaceSession.tabsByWorktree[workspaceId] = tabIds.map((tabId) => ({
        id: tabId,
        ptyId: null,
        worktreeId: workspaceId,
        title: tabId,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 0
      }))
      for (const tabId of tabIds) {
        state.workspaceSession.terminalLayoutsByTabId[tabId] = {
          root: { type: 'leaf', leafId: LEAF },
          activeLeafId: LEAF,
          expandedLeafId: null,
          buffersByLeafId: { [LEAF]: 'x' }
        }
      }
    }
    expect(await run()).toEqual({
      outcome: 'refused',
      code: 'wsl_move_export_incomplete',
      exportReason: 'scrollback_over_limit',
      reasons: ['more saved terminal history than one move carries: close some terminal tabs']
    })
  })

  it('splits projects too large together into moves that take each exactly once', async () => {
    // 'c' and 'b' hold nested workspaces, so they never part; 'e' is too large by itself.
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const { state, run } = setup(ids, ['notes'])
    const kilobytes = { a: 300, b: 200, c: 300, d: 100, e: 800, f: 300, g: 100 }
    state.automations = Object.entries(kilobytes).map(([id, size]) => ({
      ...automation(`auto-${id}`, id),
      prompt: 'x'.repeat(size * 1024)
    }))
    const moves: string[][] = []
    let left: Pick<WslMovePlan, 'repoIds' | 'folderWorkspaceIds'> = {
      repoIds: ids,
      folderWorkspaceIds: ['notes']
    }
    const refused = { outcome: 'refused', code: 'wsl_move_manifest_too_large' }
    while (moves.length < ids.length) {
      const result = await run(left)
      if ('outcome' in result) {
        expect(result).toMatchObject(refused)
        break
      }
      const { plan, exported } = result
      expect(exported.manifest.source).toMatchObject({
        scopeRepoIds: plan.repoIds,
        scopeFolderWorkspaceIds: plan.folderWorkspaceIds
      })
      moves.push([...plan.repoIds, ...plan.folderWorkspaceIds])
      const later = (kind: 'repo' | 'folder') =>
        (plan.later ?? []).flatMap((ref) => (ref.kind === kind ? [ref.id] : []))
      left = { repoIds: later('repo'), folderWorkspaceIds: later('folder') }
    }
    expect(moves).toEqual([['a'], ['b', 'c', 'd'], ['f', 'g', 'notes']])
    expect(left).toEqual({ repoIds: ['e'], folderWorkspaceIds: [] })
    // Ticked ones are named for the user to untick, never quietly left.
    expect(await run({ repoIds: ['a', 'c', 'f'] }, { repoIds: ['a', 'c', 'f'] })).toMatchObject(
      refused
    )
    // One that can't move at all takes no room from the ones behind it.
    state.automations = ['a', 'd', 'f'].map((id) => ({
      ...automation(`auto-${id}`, id),
      prompt: 'x'.repeat(400 * 1024)
    }))
    state.automations.push(automation('blocked', 'a', false))
    expect(await run({ repoIds: ['a', 'd', 'f'], folderWorkspaceIds: [] })).toMatchObject({
      plan: { repoIds: ['d'], later: [{ id: 'a' }, { id: 'f' }] }
    })
  })

  it('signs the runs it leaves out of the manifest, and keeps them inline for an older host', async () => {
    const { state, run, capabilities } = setup(['a'])
    state.automations = [automation('nightly', 'a')]
    state.automationRuns = [runIn('nightly', 'a')]
    const moved = { id: 'nightly-run', workspaceId: 'a::/home/dev/a' }
    expect(await run()).toMatchObject({
      exported: { manifest: { payload: { dormantState: { automationRuns: [moved] } } } }
    })
    capabilities.push(...advertisedOrcadMigrationBlobCapabilities({ wslHost: true }))
    const result = await run()
    if ('outcome' in result || !result.exported.runHistory) {
      throw new Error('expected the runs beside the manifest')
    }
    const { manifest, runHistory } = result.exported
    expect(manifest.payload.dormantState?.automationRuns).toBeUndefined()
    expect(orcadMigrationManifestBlobs(manifest)).toEqual([runHistory.descriptor])
    expect(createHash('sha256').update(runHistory.bytes).digest('hex')).toBe(
      runHistory.descriptor.sha256
    )
    expect(
      withOrcadMigrationAutomationRunHistory(manifest, runHistory.bytes.toString('utf8'))
    ).toMatchObject({ payload: { dormantState: { automationRuns: [moved] } } })
  })

  it('leaves only vanished workspaces here when the move is too large, never one still needed', async () => {
    const { state, run } = setup(['a', 'b'], ['folder'])
    const id = (repo: string, name: string) =>
      `${repo}::${root(`trees/${name}`).replace('/', '\\')}`
    const names = [
      'gone',
      'archived',
      'missing',
      'edited',
      'scheduled',
      'there',
      'listed',
      'shared',
      'folder',
      'late'
    ]
    const saved = [...names.map((name) => id('a', name)), id('b', 'unread'), id('b', 'shared')]
    state.folderWorkspaces[0].folderPath = root('trees\\folder')
    const note = 'n'.repeat(64_000)
    for (const worktreeId of saved) {
      state.worktreeMeta[worktreeId] = {
        displayName: worktreeId,
        comment: note,
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        isArchived: worktreeId === id('a', 'archived')
      } satisfies PersistedState['worktreeMeta'][string]
    }
    state.workspaceSession.openFilesByWorktree = {
      [id('a', 'edited')]: [
        {
          filePath: `${root('trees')}\\edited\\a.md`,
          relativePath: 'a.md',
          worktreeId: id('a', 'edited'),
          language: 'markdown',
          dirtyDraftContent: 'only here'
        }
      ]
    }
    state.automations = [{ ...automation('nightly', 'a'), workspaceId: id('a', 'scheduled') }]
    const asked: string[] = []
    const vanished = {
      driveWorkspaces: {
        savedWorktreeIds: () => saved,
        guestWorktrees: async (_distro: string, repoPath: string) =>
          repoPath === '/home/dev/b'
            ? null
            : {
                worktrees: [
                  { path: '/home/dev/trees/missing', exists: false },
                  { path: '/home/dev/trees/listed', exists: true }
                ],
                mounts: new Map<string, string>()
              },
        windowsFolderExists: async () => true
      },
      workspacesThatMustTravel: () =>
        workspacesThatMustTravel({
          peekWorktreeMetaForHost: (worktreeId) => state.worktreeMeta[worktreeId],
          getWorkspaceSession: () => state.workspaceSession,
          listAutomations: () => state.automations
        }),
      foldersAbsent: async (_id: string, _distro: string, paths: readonly string[]) => {
        asked.push(...paths)
        const late = id('a', 'late')
        state.workspaceSession.openFilesByWorktree![late] = [
          { ...state.workspaceSession.openFilesByWorktree![id('a', 'edited')][0], worktreeId: late }
        ]
        return new Set(paths.filter((path) => path !== '/home/dev/trees/there'))
      }
    }
    const fits = await run({}, {}, new Map(), vanished)
    expect(fits).toMatchObject({ plan: { unmovedPaths: [id('a', 'gone').slice(3)] } })
    const sent =
      'exported' in fits
        ? fits.exported.manifest.payload.dormantState?.worktreeMeta.map((row) => row.worktreeId)
        : []
    expect(sent?.sort()).toEqual(
      [
        ...names.slice(1).map((name) => `a::/home/dev/trees/${name}`),
        'b::/home/dev/trees/shared',
        'b::/home/dev/trees/unread'
      ].sort()
    )
    expect(asked.sort()).toEqual(
      ['gone', 'folder', 'late', 'shared', 'there'].map((name) => `/home/dev/trees/${name}`).sort()
    )

    // One that fits asks nothing and leaves nothing.
    asked.length = 0
    state.worktreeMeta[id('a', 'there')].comment = ''
    const whole = await run({}, {}, new Map(), vanished)
    expect('plan' in whole && whole.plan.unmovedPaths).toBeUndefined()
    expect(asked).toEqual([])
  })

  it('never splits a move of too many projects', async () => {
    const { run } = setup(Array.from({ length: 1025 }, (_, index) => `r${index}`))
    await expect(run()).rejects.toThrow('orcad_migration_manifest_source_too_many')
  })
})
