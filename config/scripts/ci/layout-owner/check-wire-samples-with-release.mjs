// The last shipped release's readers must read today's recorded wire samples (layout frames, layout.apply).
// session.tabs is read by store-bound client code, so its release check stays the old-phone e2e spec.
// Usage: node config/scripts/ci/layout-owner/check-wire-samples-with-release.mjs [release-tag]
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'

const RELEASE = process.argv[2] ?? 'v1.4.280'
const ROOT = process.cwd()
const SAMPLES = resolve(ROOT, 'src/shared/workspace-layout/wire-samples/samples')

const READER = `
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LayoutApplyParams } from './src/shared/rpc-contract/workspace-layout/workspace-layout-params'
import { readWorkspaceLayoutStreamFrame } from './src/shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { applyWorkspaceLayoutRecordChange } from './src/shared/workspace-layout/published-layout/workspace-layout-records'
import { workspaceLayoutFromPublished } from './src/shared/workspace-layout/published-layout/workspace-layout-from-published'

const samplesDir = process.argv[2]
const failures = []
for (const name of readdirSync(samplesDir)) {
  const read = (kind) => JSON.parse(readFileSync(join(samplesDir, name, kind + '.json'), 'utf8'))
  for (const request of read('layout-apply')) {
    const parsed = LayoutApplyParams.safeParse(request.params)
    if (!parsed.success) failures.push(name + ' layout.apply ' + request.params.command.type + ': ' + parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.code).join(', '))
  }
  const layouts = new Map()
  for (const raw of read('layout-frames')) {
    const frame = readWorkspaceLayoutStreamFrame(raw)
    if (frame?.type !== raw.type) {
      failures.push(name + ' frame ' + raw.type + ' did not read')
      continue
    }
    try {
      if (frame.type === 'snapshot') frame.workspaces.forEach((e) => layouts.set(e.key, e.layout))
      if (frame.type === 'workspace') layouts.set(frame.key, frame.layout)
      if (frame.type === 'records') {
        for (const change of frame.workspaces) {
          const next = applyWorkspaceLayoutRecordChange(layouts.get(change.key), change)
          next ? layouts.set(change.key, next) : layouts.delete(change.key)
        }
      }
      layouts.forEach((layout) => workspaceLayoutFromPublished(layout))
    } catch (error) {
      failures.push(name + ' frame ' + raw.type + ': ' + error.message)
    }
  }
}
if (failures.length > 0) {
  console.error(failures.join('\\n'))
  process.exit(1)
}
`

const dir = mkdtempSync(join(tmpdir(), 'orca-wire-release-'))
try {
  const archive = execFileSync('git', ['archive', '--format=tar', RELEASE, 'src/shared'], {
    maxBuffer: 1 << 30
  })
  execFileSync('tar', ['-x', '-C', dir], { input: archive })
  writeFileSync(join(dir, 'reader.ts'), READER)
  await build({
    entryPoints: [join(dir, 'reader.ts')],
    outfile: join(dir, 'reader.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    nodePaths: [join(ROOT, 'node_modules')],
    logLevel: 'error'
  })
  try {
    execFileSync(process.execPath, [join(dir, 'reader.cjs'), SAMPLES], { stdio: 'inherit' })
  } catch {
    console.error(
      `${RELEASE} cannot read the recorded wire samples above; keep the wire readable by it`
    )
    process.exitCode = 1
  }
  if (process.exitCode !== 1) {
    console.log(`${RELEASE} reads every recorded wire sample`)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
