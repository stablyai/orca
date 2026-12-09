#!/usr/bin/env node
// Reusable large-profile generator approximating Jinjing's teammate profile scale:
// ~3,925 worktrees, 366 repos, 8 host partitions (local + 7 remote), ~12 MB workspaceSession,
// ~4.9 MB workspaceSessionsByHostId, ~3.6 MB remoteLayoutSnapshots, ~2.0 MB worktreeMeta,
// saved pop-out windows, and populated orchestration.db + agent-session-domain.db.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { launchHiddenOrca, measureProfileDiskBytes, verifyNoStrayPids } from './app-harness.mjs'
import {
  buildRemoteLayoutSnapshots,
  buildRuntimeEnvironments,
  buildWorkspaceSessionPartition,
  deterministicUuid,
  injectLegacySpilledEntries,
  populateSqliteScaleData
} from './profile-data-builder.mjs'
import { assertSafeGeneratedDir, makePerRunTempDir, safeResetGeneratedDir } from './rig-safety.mjs'

const execFileAsync = promisify(execFile)
const GENERATOR_FORMAT = 2
const SEED_MARKERS = ['.orca-large-profile-seed-marker', '.large-profile-seed.json']
const CORPUS_MARKERS = ['.orca-large-profile-corpus-marker', '.corpus-receipt.json']

function parseArgs(argv) {
  const opts = {
    output: makePerRunTempDir('orca-large-profile-seed'),
    corpus: null,
    repos: 366,
    localRepos: 166,
    localWorktrees: 2_800,
    remoteWorktrees: 1_125,
    remotePartitions: 7,
    pairedPartitions: 2,
    popoutWindows: 2,
    orchestrationMb: 64,
    agentSessionMb: 64,
    seedBoot: true,
    force: false,
    timeoutSec: 180
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => argv[++i]
    if (arg === '--output') {
      opts.output = path.resolve(next())
    } else if (arg === '--corpus') {
      opts.corpus = path.resolve(next())
    } else if (arg === '--repos') {
      opts.repos = Number(next())
    } else if (arg === '--local-repos') {
      opts.localRepos = Number(next())
    } else if (arg === '--local-worktrees') {
      opts.localWorktrees = Number(next())
    } else if (arg === '--remote-worktrees') {
      opts.remoteWorktrees = Number(next())
    } else if (arg === '--remote-partitions') {
      opts.remotePartitions = Number(next())
    } else if (arg === '--paired-partitions') {
      opts.pairedPartitions = Number(next())
    } else if (arg === '--popout-windows') {
      opts.popoutWindows = Number(next())
    } else if (arg === '--orchestration-mb') {
      opts.orchestrationMb = Number(next())
    } else if (arg === '--agent-session-mb') {
      opts.agentSessionMb = Number(next())
    } else if (arg === '--no-seed-boot') {
      opts.seedBoot = false
    } else if (arg === '--force') {
      opts.force = true
    } else if (arg === '--timeout-sec') {
      opts.timeoutSec = Number(next())
    }
  }
  opts.corpus ??= `${opts.output}-corpus`
  return opts
}

async function runPool(items, concurrency, fn) {
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++
      await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
}

async function git(cwd, args) {
  await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_INDEX_FILE: undefined,
      GIT_COMMON_DIR: undefined
    }
  })
}

async function ensureLocalCorpus(corpusDir, { localRepos, localWorktrees, force }) {
  const receiptPath = path.join(corpusDir, '.corpus-receipt.json')
  if (!force && fs.existsSync(receiptPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(receiptPath, 'utf8'))
      if (
        existing.format === GENERATOR_FORMAT &&
        existing.localRepos === localRepos &&
        existing.localWorktrees === localWorktrees &&
        fs.existsSync(existing.realCorpusDir)
      ) {
        return existing
      }
    } catch {}
  }

  safeResetGeneratedDir(corpusDir, CORPUS_MARKERS, { label: 'corpus' })
  const realCorpusDir = fs.realpathSync(corpusDir)

  const heavyCount = Math.min(10, localRepos)
  const smallCount = Math.max(0, localRepos - heavyCount)
  const remainingExtras = Math.max(0, localWorktrees - localRepos)
  const extrasForSmall = Math.min(remainingExtras, smallCount)
  const extrasForHeavy = Math.max(0, remainingExtras - extrasForSmall)

  const repoSpecs = []
  for (let i = 0; i < localRepos; i += 1) {
    const repoName = `repo-${String(i + 1).padStart(3, '0')}`
    const repoPath = path.join(realCorpusDir, 'repos', repoName)
    let extraWorktrees = 0
    if (i < heavyCount) {
      const base = Math.floor(extrasForHeavy / heavyCount)
      const rem = extrasForHeavy % heavyCount
      extraWorktrees = base + (i < rem ? 1 : 0)
    } else if (i - heavyCount < extrasForSmall) {
      extraWorktrees = 1
    }
    repoSpecs.push({ index: i, repoName, repoPath, extraWorktrees })
  }

  const startedAt = Date.now()
  console.log(
    `[gen] Creating ${localRepos} local git repos and ${localWorktrees} total local worktrees in ${realCorpusDir}...`
  )

  await runPool(repoSpecs, 8, async (spec) => {
    fs.mkdirSync(path.join(spec.repoPath, 'src'), { recursive: true })
    await git(realCorpusDir, ['init', '-q', '-b', 'main', spec.repoPath])
    await git(spec.repoPath, ['config', 'user.email', 'perf-rig@example.invalid'])
    await git(spec.repoPath, ['config', 'user.name', 'Perf Rig'])
    fs.writeFileSync(path.join(spec.repoPath, 'README.md'), `# ${spec.repoName}\n`)
    fs.writeFileSync(
      path.join(spec.repoPath, 'src', 'index.ts'),
      `export const repo = '${spec.repoName}'\n`
    )
    await git(spec.repoPath, ['add', '-A'])
    await git(spec.repoPath, ['commit', '-q', '-m', 'init'])
  })

  const reposWithWorktrees = []
  await runPool(repoSpecs, 8, async (spec) => {
    const wtRoot = path.join(realCorpusDir, 'wt', spec.repoName)
    if (spec.extraWorktrees > 0) {
      fs.mkdirSync(wtRoot, { recursive: true })
    }
    const worktrees = [{ path: spec.repoPath, branch: 'main', isMain: true }]
    for (let w = 1; w <= spec.extraWorktrees; w += 1) {
      const branch = `feat-${String(w).padStart(4, '0')}`
      const wtPath = path.join(wtRoot, branch)
      await git(spec.repoPath, ['worktree', 'add', '-q', '-b', branch, wtPath, 'main'])
      worktrees.push({ path: wtPath, branch, isMain: false })
    }
    reposWithWorktrees[spec.index] = {
      repoName: spec.repoName,
      repoPath: spec.repoPath,
      worktrees
    }
  })

  const receipt = {
    format: GENERATOR_FORMAT,
    realCorpusDir,
    localRepos,
    localWorktrees,
    createdMs: Date.now() - startedAt,
    repos: reposWithWorktrees
  }
  fs.writeFileSync(receiptPath, `${JSON.stringify(receipt)}\n`)
  console.log(`[gen] Corpus ready in ${Math.round(receipt.createdMs / 1000)}s`)
  return receipt
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const hardTimeout = setTimeout(() => {
    console.error(`[gen] Hard timeout (${opts.timeoutSec}s) exceeded`)
    process.exit(124)
  }, opts.timeoutSec * 1000)
  hardTimeout.unref?.()

  const receiptFile = path.join(opts.output, '.large-profile-seed.json')
  if (!opts.force && fs.existsSync(receiptFile)) {
    try {
      const existing = JSON.parse(fs.readFileSync(receiptFile, 'utf8'))
      if (
        existing.format === GENERATOR_FORMAT &&
        existing.config?.repos === opts.repos &&
        existing.config?.localWorktrees === opts.localWorktrees &&
        existing.config?.remoteWorktrees === opts.remoteWorktrees &&
        existing.config?.remotePartitions === opts.remotePartitions &&
        existing.config?.pairedPartitions === Math.min(opts.pairedPartitions, opts.remotePartitions)
      ) {
        console.log(`[gen] Reusing cached large profile at ${opts.output}`)
        console.log(JSON.stringify(existing, null, 2))
        process.exit(0)
      }
    } catch {}
  }

  // Fail before generating the git corpus if --output points at a non-empty unowned directory.
  assertSafeGeneratedDir(opts.output, SEED_MARKERS, { label: 'seed output' })

  const corpus = await ensureLocalCorpus(opts.corpus, {
    localRepos: opts.localRepos,
    localWorktrees: opts.localWorktrees,
    force: opts.force
  })

  const now = Date.now()
  const repos = []
  const localWorktreeRecords = []
  const worktreeMeta = {}
  const badgeColors = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899']
  const statuses = ['in-progress', 'todo', 'in-review', 'done']

  for (let i = 0; i < corpus.repos.length; i += 1) {
    const entry = corpus.repos[i]
    const repoId = deterministicUuid(`local-repo:${entry.repoName}`)
    const nonMainPaths = entry.worktrees.filter((w) => !w.isMain).map((w) => w.path)
    repos.push({
      id: repoId,
      path: entry.repoPath,
      displayName: entry.repoName,
      badgeColor: badgeColors[i % badgeColors.length],
      addedAt: now - (corpus.repos.length - i) * 10_000,
      kind: 'git',
      executionHostId: 'local',
      externalWorktreeVisibility: 'show',
      importedExternalWorktreePaths: nonMainPaths,
      externalWorktreeInboxBaselinePaths: nonMainPaths
    })
    for (const wt of entry.worktrees) {
      localWorktreeRecords.push({
        id: `${repoId}::${wt.path}`,
        repoId,
        path: wt.path,
        branch: wt.branch
      })
    }
  }

  const sshTargets = []
  const remoteRepoCount = Math.max(0, opts.repos - opts.localRepos)
  const remotePartitionsData = []
  const pairedCount = Math.max(0, Math.min(opts.pairedPartitions, opts.remotePartitions))
  const sshPartitionCount = Math.max(0, opts.remotePartitions - pairedCount)

  for (let p = 0; p < opts.remotePartitions; p += 1) {
    if (p < sshPartitionCount) {
      const targetId = `remote-host-${p + 1}`
      const hostId = `ssh:${targetId}`
      sshTargets.push({
        id: targetId,
        label: `Remote Host ${p + 1}`,
        host: `192.0.2.${10 + p}`,
        port: 22,
        username: 'dev',
        source: 'manual',
        reconnectOnLaunch: false,
        generation: 1
      })
      remotePartitionsData.push({ kind: 'ssh', targetId, hostId, worktrees: [] })
    } else {
      const pairedIdx = p - sshPartitionCount + 1
      const envId = `paired-host-${pairedIdx}`
      const hostId = `runtime:${envId}`
      remotePartitionsData.push({ kind: 'runtime', targetId: envId, hostId, worktrees: [] })
    }
  }

  const remoteReposPerPart = Math.max(
    1,
    Math.floor(remoteRepoCount / Math.max(1, opts.remotePartitions))
  )
  for (let r = 0; r < remoteRepoCount; r += 1) {
    const pIdx = Math.min(opts.remotePartitions - 1, Math.floor(r / remoteReposPerPart))
    const part = remotePartitionsData[pIdx]
    const repoName =
      part.kind === 'runtime'
        ? `paired-repo-${String(r + 1).padStart(3, '0')}`
        : `remote-repo-${String(r + 1).padStart(3, '0')}`
    const repoPath =
      part.kind === 'runtime'
        ? `/srv/paired/${part.targetId}/${repoName}`
        : `/srv/remote/${part.targetId}/${repoName}`
    const repoId = deterministicUuid(`remote-repo:${part.targetId}:${repoName}`)
    repos.push({
      id: repoId,
      path: repoPath,
      displayName: repoName,
      badgeColor: badgeColors[(r + 2) % badgeColors.length],
      addedAt: now - r * 5_000,
      kind: 'git',
      ...(part.kind === 'ssh' ? { connectionId: part.targetId } : {}),
      executionHostId: part.hostId,
      externalWorktreeVisibility: 'show'
    })
    const wtsForRepo =
      Math.floor(opts.remoteWorktrees / Math.max(1, remoteRepoCount)) +
      (r < opts.remoteWorktrees % Math.max(1, remoteRepoCount) ? 1 : 0)
    for (let w = 0; w < wtsForRepo; w += 1) {
      const branch = w === 0 ? 'main' : `remote-feat-${String(w).padStart(3, '0')}`
      const wtPath = w === 0 ? repoPath : `${repoPath}-wt/${branch}`
      part.worktrees.push({ id: `${repoId}::${wtPath}`, repoId, path: wtPath, branch })
    }
  }

  // Create 2 local folder workspaces so legacy spilled `folder:*` entries route to `local` (like Jinjing's profile).
  const localProjectGroupId = deterministicUuid('project-group:local-folders')
  const projectGroups = [
    {
      id: localProjectGroupId,
      name: 'Local Folders',
      executionHostId: 'local',
      createdAt: now - 300_000
    }
  ]
  const folderWorkspaces = []
  for (let f = 1; f <= 2; f += 1) {
    const folderId = `legacy-folder-${f}`
    const folderPath = path.join(corpus.realCorpusDir, 'folders', folderId)
    fs.mkdirSync(folderPath, { recursive: true })
    folderWorkspaces.push({
      id: folderId,
      projectGroupId: localProjectGroupId,
      name: `Legacy Folder ${f}`,
      path: folderPath,
      executionHostId: 'local',
      createdAt: now - (3 - f) * 120_000
    })
  }

  const allWorktrees = [
    ...localWorktreeRecords.map((w) => ({ ...w, hostId: 'local' })),
    ...remotePartitionsData.flatMap((p) => p.worktrees.map((w) => ({ ...w, hostId: p.hostId })))
  ]
  const metaLimit = Math.min(allWorktrees.length, 2_768)
  for (let i = 0; i < metaLimit; i += 1) {
    const wt = allWorktrees[i]
    worktreeMeta[wt.id] = {
      instanceId: deterministicUuid(`inst:${wt.id}`),
      hostId: wt.hostId,
      displayName: `${wt.branch} (${i + 1})`,
      comment:
        i % 3 === 0
          ? `Investigating scaling behavior for branch ${wt.branch} across partitions and multi-window layout state.`
          : '',
      linkedIssue: i % 5 === 0 ? 10000 + i : null,
      linkedPR: i % 2 === 0 ? 50000 + i : null,
      linkedLinearIssue: i % 4 === 0 ? `STA-${20000 + i}` : null,
      isArchived: i % 25 === 0,
      isUnread: i % 9 === 0,
      isPinned: i < 12,
      sortOrder: i,
      lastActivityAt: now - i * 30_000,
      createdAt: now - (metaLimit - i) * 60_000,
      orcaCreatedAt: now - (metaLimit - i) * 60_000,
      baseRef: 'main',
      workspaceStatus: statuses[i % statuses.length]
    }
  }

  const workspaceSession = buildWorkspaceSessionPartition({
    hostId: 'local',
    worktrees: localWorktreeRecords,
    now,
    includeScrollbackPadding: true,
    includeBrowserHistory: true
  })

  const workspaceSessionsByHostId = {}
  const pairedPartitions = remotePartitionsData.filter((p) => p.kind === 'runtime')
  let spilledEntriesCount = 0
  for (const part of remotePartitionsData) {
    const session = buildWorkspaceSessionPartition({
      hostId: part.hostId,
      worktrees: part.worktrees,
      now,
      includeScrollbackPadding: false,
      includeBrowserHistory: false
    })
    workspaceSessionsByHostId[part.hostId] = session
  }
  // Inject 5 legacy spilled local-routed entries across paired runtime:* partitions (2 folder:* + 3 local worktrees).
  if (pairedPartitions.length > 0) {
    const firstPaired = pairedPartitions[0]
    const folderSpills = folderWorkspaces.map((fw) => ({
      id: `folder:${fw.id}`,
      branch: fw.name
    }))
    injectLegacySpilledEntries(workspaceSessionsByHostId[firstPaired.hostId], {
      hostId: firstPaired.hostId,
      spilledWorktrees: folderSpills,
      now
    })
    spilledEntriesCount += folderSpills.length

    const secondPaired = pairedPartitions[1] ?? firstPaired
    const localRepoId = repos[0]?.id ?? deterministicUuid('local-repo:legacy-spill')
    const localSpills = [1, 2, 3].map((idx) => ({
      id: `${localRepoId}::${path.join(corpus.realCorpusDir, 'legacy-spilled', `wt-${idx}`)}`,
      branch: `legacy-spilled-${idx}`
    }))
    injectLegacySpilledEntries(workspaceSessionsByHostId[secondPaired.hostId], {
      hostId: secondPaired.hostId,
      spilledWorktrees: localSpills,
      now
    })
    spilledEntriesCount += localSpills.length
  }

  const remoteLayoutSnapshots = buildRemoteLayoutSnapshots(remotePartitionsData, now)

  const profileData = {
    schemaVersion: 1,
    repos,
    projects: [],
    projectHostSetups: [],
    projectGroups,
    folderWorkspaces,
    sparsePresetsByRepo: {},
    worktreeMeta,
    worktreeLineageById: {},
    workspaceLineageByChildKey: {},
    settings: {
      agentStatusHooksEnabled: false,
      telemetry: {
        optedIn: false,
        installId: '00000000-0000-4000-8000-000000000000',
        existedBeforeTelemetryRelease: false
      }
    },
    ui: {
      lastActiveRepoId: repos[0]?.id ?? null,
      lastActiveWorktreeId: localWorktreeRecords[0]?.id ?? null,
      activeView: 'terminal',
      sidebarWidth: 280,
      sidebarOpen: true,
      rightSidebarOpen: false,
      rightSidebarTab: 'files',
      rightSidebarExplorerView: 'files',
      rightSidebarWidth: 320,
      groupBy: 'repo',
      sortBy: 'recent',
      projectOrderBy: 'recent',
      showActiveOnly: false,
      hideDefaultBranchWorkspace: false,
      filterRepoIds: [],
      collapsedGroups: [],
      uiZoomLevel: 0,
      editorFontZoomLevel: 0,
      worktreeCardProperties: ['branch', 'pr', 'activity'],
      contextualToursSeenIds: [
        'workspace-board',
        'browser',
        'tasks',
        'automations',
        'workspace-creation'
      ],
      contextualToursAutoEligible: false,
      projectOrderManualDefaultNoticeDismissed: true
    },
    githubCache: { pr: {}, issue: {} },
    workspaceSession,
    workspaceSessionsByHostId,
    remoteLayoutSnapshots,
    sshTargets,
    deletedSshConfigAliases: [],
    sshRemotePtyLeases: [],
    migrationUnsupportedPtyEntries: [],
    legacyPaneKeyAliasEntries: [],
    automations: [],
    automationRuns: [],
    onboarding: { flowVersion: 2, closedAt: 1, outcome: 'completed', lastCompletedStep: 3 }
  }

  safeResetGeneratedDir(opts.output, SEED_MARKERS, { label: 'seed output' })
  const dataJsonPath = path.join(opts.output, 'orca-data.json')
  fs.writeFileSync(dataJsonPath, JSON.stringify(profileData))

  // Register paired runtime environments so boot reconciliation preserves runtime:* session partitions
  // without attempting to dial any network host (connectionDependency: 'ssh-tunnel').
  const runtimeEnvironments = buildRuntimeEnvironments(remotePartitionsData, now)
  if (runtimeEnvironments.length > 0) {
    fs.writeFileSync(
      path.join(opts.output, 'orca-environments.json'),
      JSON.stringify({ version: 1, environments: runtimeEnvironments }, null, 2)
    )
  }

  const domainBytes = {
    workspaceSessionMb:
      Math.round((Buffer.byteLength(JSON.stringify(workspaceSession)) / 1048576) * 100) / 100,
    workspaceSessionsByHostIdMb:
      Math.round((Buffer.byteLength(JSON.stringify(workspaceSessionsByHostId)) / 1048576) * 100) /
      100,
    remoteLayoutSnapshotsMb:
      Math.round((Buffer.byteLength(JSON.stringify(remoteLayoutSnapshots)) / 1048576) * 100) / 100,
    worktreeMetaMb:
      Math.round((Buffer.byteLength(JSON.stringify(worktreeMeta)) / 1048576) * 100) / 100,
    totalJsonMb: Math.round((fs.statSync(dataJsonPath).size / 1048576) * 100) / 100
  }
  console.log('[gen] Wrote orca-data.json:', JSON.stringify(domainBytes))

  let bootSummary = null
  let sqliteSummary = null

  if (opts.seedBoot) {
    const pidLog = path.join(opts.output, 'seed-boot-pids.ndjson')
    const seedSandboxHome = path.join(opts.output, '.sandbox-home')
    console.log(
      '[gen] Booting hidden test app once to initialize SQLite stores & pop-out windows...'
    )
    const app = await launchHiddenOrca({
      userDataDir: opts.output,
      sandboxHome: seedSandboxHome,
      pidLog,
      label: 'seed-boot',
      bootTimeoutMs: 90_000
    })
    try {
      await new Promise((r) => setTimeout(r, 4_000))
      const openedPopouts = []
      for (let w = 0; w < opts.popoutWindows; w += 1) {
        const targetWt = localWorktreeRecords[w + 1]
        if (!targetWt) {
          break
        }
        const res = await app.rendererClient.evalJson(
          `(async () => window.api.runtime.call({
            method: 'window.claim',
            params: {
              item: { kind: 'workspace', hostId: 'local', workspaceKey: ${JSON.stringify(targetWt.id)} },
              target: 'new-window'
            }
          }))()`,
          { timeoutMs: 20_000 }
        )
        openedPopouts.push({
          worktreeId: targetWt.id,
          ok: Boolean(res?.ok && res?.result?.ok !== false)
        })
        await new Promise((r) => setTimeout(r, 1_500))
      }
      bootSummary = {
        targetsReadyMs: app.targetsReadyMs,
        sessionReadyMs: app.sessionReadyMs,
        openedPopouts
      }
    } finally {
      await app.close({ graceful: true })
      fs.rmSync(seedSandboxHome, { recursive: true, force: true })
    }
    const stray = verifyNoStrayPids(pidLog)
    if (stray.alive.length > 0) {
      throw new Error(`Stray PIDs after seed boot: ${JSON.stringify(stray.alive)}`)
    }
    sqliteSummary = populateSqliteScaleData(opts.output, {
      orchestrationMb: opts.orchestrationMb,
      agentSessionMb: opts.agentSessionMb
    })
  }

  const diskFiles = measureProfileDiskBytes(opts.output)
  const receipt = {
    format: GENERATOR_FORMAT,
    createdAt: new Date().toISOString(),
    config: {
      repos: repos.length,
      localRepos: opts.localRepos,
      localWorktrees: localWorktreeRecords.length,
      remoteWorktrees: remotePartitionsData.reduce((a, p) => a + p.worktrees.length, 0),
      totalWorktrees: allWorktrees.length,
      remotePartitions: opts.remotePartitions,
      pairedPartitions: pairedCount,
      spilledEntries: spilledEntriesCount,
      totalPartitions: opts.remotePartitions + 1,
      popoutWindows: opts.popoutWindows,
      orchestrationMb: opts.orchestrationMb,
      agentSessionMb: opts.agentSessionMb
    },
    domainBytes,
    bootSummary,
    sqliteSummary,
    diskFiles
  }
  fs.writeFileSync(receiptFile, `${JSON.stringify(receipt, null, 2)}\n`)
  console.log('[gen] Large profile ready:', JSON.stringify(receipt, null, 2))
  console.log(`[gen] Seed path: ${opts.output}`)
  console.log(
    `[gen] Run rig: node config/scripts/performance/large-profile/run-large-profile-rig.mjs --seed ${JSON.stringify(opts.output)}`
  )
  console.log(
    `[gen] Cleanup when done: rm -rf ${JSON.stringify(opts.output)} ${JSON.stringify(opts.corpus)}`
  )
  process.exit(0)
}

main().catch((error) => {
  console.error('[gen] Failed:', error)
  process.exit(1)
})
