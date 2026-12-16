// The last shipped release's readers must read every recorded wire sample and today's live samples
// (layout frames folded and compared field by field, layout.apply requests parsed).
// session.tabs is read by store-bound client code, so its release check stays the old-phone e2e spec.
// Usage: node config/scripts/ci/layout-owner/check-wire-samples-with-release.mjs [release-tag]
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'

const ROOT = process.cwd()

function defaultReleaseTag() {
  if (process.env.ORCA_COMPAT_OLD_RELEASE) {
    return `v${process.env.ORCA_COMPAT_OLD_RELEASE}`
  }
  const workflow = readFileSync(resolve(ROOT, '.github/workflows/pr.yml'), 'utf8')
  const match = workflow.match(/^\s*ORCA_COMPAT_OLD_RELEASE:\s*['"]?([^'"\s]+)['"]?/m)
  if (!match) {
    throw new Error('Pass a release tag or set ORCA_COMPAT_OLD_RELEASE in .github/workflows/pr.yml')
  }
  return `v${match[1]}`
}

const RELEASE = process.argv[2] ?? defaultReleaseTag()
const SAMPLES = resolve(ROOT, 'src/shared/workspace-layout/wire-samples')

// Release readers come from the extracted tag; the check and today's live producer from this tree.
const READER = `
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LayoutApplyParams, LayoutReportViewParams } from './src/shared/rpc-contract/workspace-layout/workspace-layout-params'
import { readWorkspaceLayoutStreamFrame } from './src/shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import { applyWorkspaceLayoutRecordChange } from './src/shared/workspace-layout/published-layout/workspace-layout-records'
import { workspaceLayoutFromPublished } from './src/shared/workspace-layout/published-layout/workspace-layout-from-published'
import { checkWireRecording } from ${JSON.stringify(join(SAMPLES, 'wire-sample-checks.ts'))}
import { recordWireScenario, WIRE_SAMPLE_WORKSPACE } from ${JSON.stringify(join(SAMPLES, 'wire-sample-scenario.test-fixture.ts'))}

const copy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
const readers = {
  parseApplyParams: (params) => LayoutApplyParams.safeParse(params).success,
  readFrame: readWorkspaceLayoutStreamFrame,
  applyRecordChange: (before, change) => applyWorkspaceLayoutRecordChange(copy(before), copy(change)),
  toWorkspace: (layout) => workspaceLayoutFromPublished(copy(layout))
}
const samplesDir = join(process.argv[2], 'samples')
const recordings = readdirSync(samplesDir).map((name) => {
  const read = (kind) => JSON.parse(readFileSync(join(samplesDir, name, kind + '.json'), 'utf8'))
  return [name, { 'layout-apply': read('layout-apply'), 'layout-frames': read('layout-frames'), 'layout-reads': read('layout-reads') }]
})
const failures = []
try {
  recordings.push(['live', copy(recordWireScenario())])
} catch (error) {
  failures.push("live: today's producer failed: " + error.message)
}
failures.push(...recordings.flatMap(([name, recording]) =>
  checkWireRecording(readers, recording, WIRE_SAMPLE_WORKSPACE).map((failure) => name + ': ' + failure)
))
const remoteDir = join(process.argv[2], 'remote-client-samples')
for (const file of readdirSync(remoteDir).filter((name) => name.endsWith('.json'))) {
  const sample = JSON.parse(readFileSync(join(remoteDir, file), 'utf8'))
  failures.push(
    ...checkWireRecording(
      readers,
      {
        'layout-apply': [],
        'layout-frames': sample['layout-frames'],
        'layout-reads': sample['layout-reads']
      },
      sample.workspace
    ).map((failure) => 'remote/' + file + ': ' + failure)
  )
  for (const [index, report] of (sample['layout-report-view'] ?? []).entries()) {
    if (!LayoutReportViewParams.safeParse(report).success) {
      failures.push('remote/' + file + ': layout.reportView[' + index + '] did not parse')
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
    console.log(`${RELEASE} reads every recorded and live wire sample`)
  } catch {
    console.error(`${RELEASE} cannot read the wire samples above; keep the wire readable by it`)
    process.exitCode = 1
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
