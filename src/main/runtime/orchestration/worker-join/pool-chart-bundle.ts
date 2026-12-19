import { access, readdir, readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { parse } from 'yaml'
import {
  getAppEnvironment,
  hasAppEnvironment
} from '../../../../shared/app-lifecycle/app-environment'
import type {
  CoordinatorJoinEndpoint,
  JoinablePool,
  JoinablePoolBundle
} from '../../../../shared/orchestration/worker-join/worker-join-contract'
import { gzipTar, type TarEntry } from './pool-chart-tar'
import {
  renderJoinSecretManifest,
  renderPoolChartValues,
  renderPoolReadme
} from './pool-chart-values'

/** One archive per download: <pool>-orca-workers/{README.md, join-secret.yaml, chart/}. */

const CHART_DIR = join('fleet', 'worker-pool-chart')
/** Golden render inputs for CI; not part of the chart. Hidden directories are skipped too. */
const SKIPPED = new Set(['ci'])

function candidateChartDirs(): string[] {
  const candidates: string[] = []
  if (process.resourcesPath) {
    candidates.push(join(process.resourcesPath, CHART_DIR))
  }
  if (hasAppEnvironment() && getAppEnvironment().isPackaged()) {
    candidates.push(join(getAppEnvironment().getAppPath(), CHART_DIR))
    return candidates
  }
  for (const root of [
    hasAppEnvironment() ? getAppEnvironment().getAppPath() : null,
    process.cwd()
  ]) {
    if (root) {
      candidates.push(join(root, 'resources', CHART_DIR))
    }
  }
  return candidates
}

export async function resolvePoolChartDir(
  candidates: readonly string[] = candidateChartDirs()
): Promise<string | null> {
  for (const dir of candidates) {
    try {
      await access(join(dir, 'Chart.yaml'))
      await access(join(dir, 'templates', 'statefulset.yaml'))
      return dir
    } catch {
      // next candidate
    }
  }
  return null
}

type ChartFile = { path: string; content: Buffer }

async function readChartFiles(dir: string, prefix = ''): Promise<ChartFile[]> {
  const entries = await readdir(join(dir, prefix), { withFileTypes: true })
  const files: ChartFile[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = prefix ? posix.join(prefix, entry.name) : entry.name
    if (entry.isDirectory()) {
      if (!SKIPPED.has(path) && !entry.name.startsWith('.')) {
        files.push(...(await readChartFiles(dir, path)))
      }
    } else if (entry.isFile()) {
      files.push({ path, content: await readFile(join(dir, ...path.split('/'))) })
    }
  }
  return files
}

function chartVersion(files: readonly ChartFile[]): string {
  const chart: unknown = parse(files.find((f) => f.path === 'Chart.yaml')?.content.toString() ?? '')
  const version =
    chart && typeof chart === 'object' && 'version' in chart ? String(chart.version) : ''
  if (!/^[0-9A-Za-z.+-]{1,32}$/.test(version)) {
    throw new Error('Worker pool chart has no valid version')
  }
  return version
}

function directoriesOf(paths: readonly string[]): string[] {
  const dirs = new Set<string>()
  for (const path of paths) {
    const parts = path.split('/')
    for (let i = 1; i < parts.length; i++) {
      dirs.add(`${parts.slice(0, i).join('/')}/`)
    }
  }
  return [...dirs].sort()
}

export type PoolBundleInput = {
  pool: JoinablePool
  coordinator: CoordinatorJoinEndpoint
  /** Secret: written only into join-secret.yaml. */
  link: string
  /** Secret: the on-demand manager's own link, beside the pool link. */
  managerLink: string | null
  chartDir: string
}

export async function buildPoolBundle(input: PoolBundleInput): Promise<JoinablePoolBundle> {
  const { pool, coordinator, link, managerLink } = input
  const chart = await readChartFiles(input.chartDir)
  const version = chartVersion(chart)
  const root = `${pool.name}-orca-workers`
  const files = new Map<string, { content: Buffer; mode: number }>()
  for (const file of chart) {
    const content =
      file.path === 'values.yaml'
        ? Buffer.from(renderPoolChartValues(file.content.toString(), pool, coordinator))
        : file.content
    files.set(`${root}/chart/${file.path}`, { content, mode: 0o644 })
  }
  files.set(`${root}/README.md`, {
    content: Buffer.from(renderPoolReadme(pool, coordinator)),
    mode: 0o644
  })
  files.set(`${root}/join-secret.yaml`, {
    content: Buffer.from(renderJoinSecretManifest(pool, link, managerLink)),
    mode: 0o600
  })
  const entries: TarEntry[] = [
    ...directoriesOf([...files.keys()]).map((path) => ({ path, mode: 0o755, content: null })),
    ...[...files].map(([path, file]) => ({ path, ...file }))
  ]
  return {
    fileName: `${root}-${version}.tgz`,
    base64: (await gzipTar(entries)).toString('base64')
  }
}
