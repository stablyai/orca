import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { OrchestrationChartBlueprint } from '../../../../shared/orchestration/charts/chart-schema'
import {
  CHART_YAML_MAX_BYTES,
  serializeChartToYaml
} from '../../../../shared/orchestration/charts/chart-yaml-codec'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RpcCallerIdentity } from '../../rpc/callers/rpc-caller-identity'
import type { RpcContext } from '../../rpc/core'
import { createOrchestrationRpcHarness } from '../../rpc/methods/orchestration/rpc-test-harness'
import {
  deleteRepoChart,
  listRepoCharts,
  readRepoChart,
  writeRepoChart
} from './repo-chart-file-store'

const harness = createOrchestrationRpcHarness()
const tempDirs: string[] = []

afterEach(async () => {
  harness.cleanup()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function makeProjectBlueprint(
  overrides: Partial<OrchestrationChartBlueprint> = {}
): OrchestrationChartBlueprint {
  return {
    schemaVersion: 1,
    id: overrides.id ?? 'chart_proj_1',
    slug: overrides.slug ?? 'team-flow',
    name: overrides.name ?? 'Team Flow',
    shape: overrides.shape ?? 'pipeline',
    scope: overrides.scope ?? 'project',
    seats: overrides.seats ?? [
      {
        id: 'planner',
        role: 'Planner',
        agentId: 'codex',
        brief: 'Design plan.',
        workspaceMode: 'current',
        position: { x: 0, y: 0 }
      },
      {
        id: 'builder',
        role: 'Builder',
        agentId: 'claude',
        brief: 'Implement plan.',
        workspaceMode: 'new-child',
        position: { x: 240, y: 0 }
      }
    ],
    edges: overrides.edges ?? [
      {
        id: 'edge_1',
        source: 'planner',
        target: 'builder',
        kind: 'handoff',
        gate: { enabled: true, maxRejectRounds: 2, criteria: 'Tests pass' }
      }
    ],
    updatedAt: overrides.updatedAt ?? '2026-12-08T12:00:00.000Z',
    ...(overrides.projectId ? { projectId: overrides.projectId } : {})
  }
}

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

it('performs atomic round-trip write, list, read, overwrite, and delete under .orca/orchestration', async () => {
  const root = await createTempDir('orca-repo-chart-')
  expect(await listRepoCharts(root)).toEqual({ charts: [], warnings: [] })
  expect(await readRepoChart(root, 'team-flow')).toBeNull()
  expect(await deleteRepoChart(root, 'team-flow')).toBe(false)

  const saved = await writeRepoChart(root, makeProjectBlueprint(), 'repo_1')
  expect(saved.scope).toBe('project')
  expect(saved.projectId).toBe('repo_1')

  const diskYaml = await readFile(join(root, '.orca', 'orchestration', 'team-flow.yaml'), 'utf8')
  expect(diskYaml).toContain('slug: team-flow')

  await writeRepoChart(root, makeProjectBlueprint({ name: 'Team Flow v2' }), 'repo_1')
  const listed = await listRepoCharts(root, 'repo_1')
  expect(listed.warnings).toEqual([])
  expect(listed.charts).toHaveLength(1)
  expect(listed.charts[0]?.name).toBe('Team Flow v2')
  expect((await readRepoChart(root, 'team-flow', 'repo_1'))?.name).toBe('Team Flow v2')

  expect(await deleteRepoChart(root, 'team-flow')).toBe(true)
  expect(await deleteRepoChart(root, 'team-flow')).toBe(false)
  expect(await readRepoChart(root, 'team-flow')).toBeNull()
})

it('uses filename slug authority and isolates malformed, reserved-slug, and oversized YAML files', async () => {
  const root = await createTempDir('orca-repo-warn-')
  await writeRepoChart(root, makeProjectBlueprint({ slug: 'good' }), 'repo_1')

  const chartDir = join(root, '.orca', 'orchestration')
  await writeFile(join(chartDir, 'broken.yaml'), 'seats: [::invalid', 'utf8')
  await writeFile(
    join(chartDir, 'renamed-on-disk.yaml'),
    serializeChartToYaml(makeProjectBlueprint({ slug: 'stale-internal-slug', name: 'Renamed' })),
    'utf8'
  )
  await writeFile(join(chartDir, 'con.yaml'), 'name: Reserved\n', 'utf8')
  await writeFile(join(chartDir, 'huge.yaml'), 'x'.repeat(CHART_YAML_MAX_BYTES + 16), 'utf8')

  await expect(readRepoChart(root, 'huge')).rejects.toMatchObject({ code: 'invalid_chart' })

  const listed = await listRepoCharts(root, 'repo_1')
  expect(listed.charts.map((chart) => chart.slug)).toEqual(['good', 'renamed-on-disk'])
  expect(listed.warnings.map((warning) => warning.file)).toEqual([
    'broken.yaml',
    'con.yaml',
    'huge.yaml'
  ])
})

it.skipIf(process.platform === 'win32')(
  'rejects symlinks on .orca, .orca/orchestration, and <slug>.yaml',
  async () => {
    const outside = await createTempDir('orca-outside-')
    await writeFile(
      join(outside, 'leak.yaml'),
      serializeChartToYaml(makeProjectBlueprint({ slug: 'leak' })),
      'utf8'
    )

    // Symlinked .orca directory
    const linkOrcaRoot = await createTempDir('orca-sym-dotorca-')
    await symlink(outside, join(linkOrcaRoot, '.orca'), 'dir')
    await expect(listRepoCharts(linkOrcaRoot)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(readRepoChart(linkOrcaRoot, 'leak')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      writeRepoChart(linkOrcaRoot, makeProjectBlueprint({ slug: 'leak' }))
    ).rejects.toMatchObject({
      code: 'forbidden'
    })
    await expect(deleteRepoChart(linkOrcaRoot, 'leak')).rejects.toMatchObject({ code: 'forbidden' })

    // Symlinked .orca/orchestration directory
    const linkSubdirRoot = await createTempDir('orca-sym-subdir-')
    await mkdir(join(linkSubdirRoot, '.orca'))
    await symlink(outside, join(linkSubdirRoot, '.orca', 'orchestration'), 'dir')
    await expect(listRepoCharts(linkSubdirRoot)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(readRepoChart(linkSubdirRoot, 'leak')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      writeRepoChart(linkSubdirRoot, makeProjectBlueprint({ slug: 'leak' }))
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(deleteRepoChart(linkSubdirRoot, 'leak')).rejects.toMatchObject({
      code: 'forbidden'
    })

    // Symlinked <slug>.yaml alongside a valid sibling
    const linkFileRoot = await createTempDir('orca-sym-file-')
    await writeRepoChart(linkFileRoot, makeProjectBlueprint({ slug: 'valid-sibling' }))
    await symlink(
      join(outside, 'leak.yaml'),
      join(linkFileRoot, '.orca', 'orchestration', 'leak.yaml'),
      'file'
    )
    await expect(readRepoChart(linkFileRoot, 'leak')).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      writeRepoChart(linkFileRoot, makeProjectBlueprint({ slug: 'leak' }))
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(deleteRepoChart(linkFileRoot, 'leak')).rejects.toMatchObject({ code: 'forbidden' })

    const listed = await listRepoCharts(linkFileRoot)
    expect(listed.charts.map((c) => c.slug)).toEqual(['valid-sibling'])
    expect(listed.warnings).toEqual([
      { file: 'leak.yaml', message: 'Skipped symlinked chart YAML file.' }
    ])
  }
)

it('rejects traversal/reserved slugs, enforces slug ownership, and retires old filename on rename', async () => {
  const root = await createTempDir('orca-repo-slug-')
  await expect(readRepoChart(root, '../leak')).rejects.toMatchObject({
    code: 'invalid_chart'
  })
  await expect(writeRepoChart(root, makeProjectBlueprint({ slug: 'con' }))).rejects.toMatchObject({
    code: 'invalid_chart'
  })
  await expect(deleteRepoChart(root, '../leak')).rejects.toMatchObject({
    code: 'invalid_chart'
  })

  const alpha = await writeRepoChart(
    root,
    makeProjectBlueprint({ id: 'proj_alpha', slug: 'alpha', name: 'Alpha' }),
    'repo_1'
  )
  await expect(
    writeRepoChart(
      root,
      makeProjectBlueprint({ id: 'proj_other', slug: 'alpha', name: 'Collision' }),
      'repo_1'
    )
  ).rejects.toMatchObject({ code: 'chart_slug_conflict' })

  await writeRepoChart(root, { ...alpha, slug: 'beta', name: 'Beta' }, 'repo_1')
  const listed = await listRepoCharts(root, 'repo_1')
  expect(listed.charts.map((c) => `${c.id}:${c.slug}`)).toEqual(['proj_alpha:beta'])
})

it('enforces owner checks and local vs SSH workspace scoping on chart CRUD RPCs', async () => {
  const localRoot = await createTempDir('orca-rpc-workspace-')
  const state = harness.setup(false)
  let connectionId: string | null = null
  vi.spyOn(state.runtime, 'showTerminalWorkspaceLaunchScope').mockImplementation(
    async (selector) => ({
      id: selector,
      path: localRoot,
      connectionId,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only repo fields read by chart storage.
      repo: { id: 'repo_local', name: 'orca', path: localRoot } as never,
      folderWorkspace: null
    })
  )

  const deniedCallers: (RpcCallerIdentity | undefined)[] = [
    undefined,
    { kind: 'local-cli' },
    { kind: 'paired-device', deviceId: 'paired-desktop' },
    { kind: 'paired-device', deviceId: 'paired-agent', agent: true }
  ]
  const profileBlueprint = makeProjectBlueprint({
    id: 'chart_rpc_profile',
    slug: 'rpc-profile',
    scope: 'profile'
  })

  for (const caller of deniedCallers) {
    const ctx: RpcContext = { runtime: state.runtime, caller }
    await expect(
      harness.call('orchestration.chartSave', { blueprint: profileBlueprint }, ctx)
    ).rejects.toMatchObject({ code: 'owner_required' })
    await expect(
      harness.call('orchestration.chartDelete', { id: 'chart_rpc_profile', scope: 'profile' }, ctx)
    ).rejects.toMatchObject({ code: 'owner_required' })
  }

  const desktopCtx: RpcContext = { runtime: state.runtime, caller: { kind: 'desktop' } }
  const mobileCtx: RpcContext = {
    runtime: state.runtime,
    caller: { kind: 'paired-device', deviceId: 'phone-1' },
    clientKind: 'mobile',
    clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
  }

  // validateOnly returns without saving; invalid blueprint throws invalid_chart when saving
  const invalidBlueprint: OrchestrationChartBlueprint = {
    ...profileBlueprint,
    edges: [{ id: 'bad_edge', source: 'planner', target: 'missing_seat', kind: 'handoff' }]
  }
  const validated = await harness.call(
    'orchestration.chartSave',
    {
      blueprint: invalidBlueprint,
      validateOnly: true
    },
    desktopCtx
  )
  expect(validated).toMatchObject({ saved: false, validation: { valid: false } })

  await expect(
    harness.call('orchestration.chartSave', { blueprint: invalidBlueprint }, desktopCtx)
  ).rejects.toMatchObject({ code: 'invalid_chart' })

  // Save profile + project charts
  await harness.call('orchestration.chartSave', { blueprint: profileBlueprint }, desktopCtx)
  await harness.call(
    'orchestration.chartSave',
    { blueprint: makeProjectBlueprint({ slug: 'rpc-project' }), worktree: 'ws_local' },
    mobileCtx
  )

  const combined = await harness.call(
    'orchestration.chartList',
    { worktree: 'ws_local' },
    { runtime: state.runtime }
  )
  expect(combined).toMatchObject({
    warnings: [],
    charts: [
      expect.objectContaining({ slug: 'rpc-project' }),
      expect.objectContaining({ slug: 'rpc-profile' })
    ]
  })

  const fetched = await harness.call(
    'orchestration.chartGet',
    { slug: 'rpc-project', scope: 'project', worktree: 'ws_local' },
    { runtime: state.runtime }
  )
  expect(fetched).toMatchObject({
    chart: { slug: 'rpc-project', scope: 'project' },
    validation: { valid: true }
  })

  // Delete requires explicit project scope to delete repo YAML
  expect(
    await harness.call('orchestration.chartDelete', { slug: 'rpc-project' }, desktopCtx)
  ).toEqual({ deleted: false, scope: 'profile' })
  expect(
    await harness.call(
      'orchestration.chartDelete',
      { slug: 'rpc-project', scope: 'project', worktree: 'ws_local' },
      desktopCtx
    )
  ).toEqual({ deleted: true, scope: 'project' })

  // SSH remote workspace returns non-fatal warning on chartList and refuses project get/save/delete
  connectionId = 'ssh:box'
  const sshList = await harness.call('orchestration.chartList', { worktree: 'ws_ssh' }, desktopCtx)
  expect(sshList).toMatchObject({
    charts: [expect.objectContaining({ slug: 'rpc-profile', scope: 'profile' })],
    warnings: [expect.objectContaining({ file: '.orca/orchestration' })]
  })
  await expect(
    harness.call(
      'orchestration.chartSave',
      { blueprint: makeProjectBlueprint({ slug: 'ssh-fail' }), worktree: 'ws_ssh' },
      desktopCtx
    )
  ).rejects.toMatchObject({ code: 'unsupported_remote_workspace' })
  await expect(
    harness.call(
      'orchestration.chartGet',
      { slug: 'ssh-fail', scope: 'project', worktree: 'ws_ssh' },
      desktopCtx
    )
  ).rejects.toMatchObject({ code: 'unsupported_remote_workspace' })
})
