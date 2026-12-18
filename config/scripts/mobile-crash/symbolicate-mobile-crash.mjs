// Turns the frames of an Orca Mobile crash report into source files and lines.
// Usage: pnpm mobile:symbolicate <report.txt> [--maps <directory>]
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping'
import { runProcessSync } from '@orca/process-host'
import { isDirectInvocation } from '../tool-invocation/script-entry-detection.mjs'

const REPO = 'stablyai/orca'
const FRAME = /^(\s*(?:- \w+: )?at )(.*?) \(([^()\s]+):(\d+):(\d+)\)\s*$/

function field(report, label) {
  const line = report.split('\n').find((candidate) => candidate.startsWith(`${label}: `))
  return line ? line.slice(label.length + 2).trim() : null
}

/** The release that holds a report's maps: the desktop's for a page crash, the app's otherwise. */
export function mapsReleaseFor(report) {
  const desktopVersion = field(report, 'Desktop version')
  if (field(report, 'Source') === 'mobile-page' && desktopVersion) {
    const tag = `v${desktopVersion}`
    return { tag, asset: `orca-mobile-page-sourcemaps-${tag}.zip` }
  }
  // "0.0.40 (212)": the version names the release, the build the asset.
  const app = /^(\S+) \((\S+)\)$/.exec(field(report, 'App version') ?? '')
  const platform = (field(report, 'Platform') ?? '').split(' ')[0]
  if (!app || (platform !== 'android' && platform !== 'ios')) {
    return null
  }
  const tag = platform === 'ios' ? `mobile-ios-symbols-v${app[1]}` : `android-v${app[1]}`
  return { tag, asset: `orca-mobile-${platform}-sourcemaps-${app[1]}-${app[2]}.zip` }
}

function run(program, args) {
  const result = runProcessSync({ program, args, timeoutMs: 300_000 })
  if (result.code !== 0) {
    throw new Error(`${program} ${args.join(' ')} failed: ${result.stderr.trim()}`)
  }
}

function downloadMaps({ tag, asset }) {
  const directory = join(
    homedir(),
    '.cache',
    'orca-mobile-sourcemaps',
    asset.slice(0, -'.zip'.length)
  )
  if (!existsSync(directory)) {
    const downloads = `${directory}.download`
    mkdirSync(downloads, { recursive: true })
    run('gh', [
      'release',
      'download',
      tag,
      '--repo',
      REPO,
      '--pattern',
      asset,
      '--dir',
      downloads,
      '--clobber'
    ])
    // Unpacked beside its final place, so a failed unzip is never taken for a finished one.
    run('unzip', ['-q', '-o', join(downloads, asset), '-d', join(downloads, 'maps')])
    renameSync(join(downloads, 'maps'), directory)
  }
  return directory
}

function findMaps(directory) {
  const maps = new Map()
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.map')) {
      maps.set(entry.name.slice(0, -'.map'.length), join(entry.parentPath, entry.name))
    }
  }
  return maps
}

/** The report with every frame its maps cover rewritten as `at name (source:line:column)`. */
export function symbolicateReport(report, mapPaths) {
  const loaded = new Map()
  const traceMap = (script) => {
    if (!loaded.has(script)) {
      const path = mapPaths.get(script)
      loaded.set(script, path ? new TraceMap(readFileSync(path, 'utf8')) : null)
    }
    return loaded.get(script)
  }
  return report
    .split('\n')
    .map((line) => {
      const match = FRAME.exec(line)
      const map = match ? traceMap(match[3]) : null
      if (!map) {
        return line
      }
      const [, lead, fn, script, lineNumber, column] = match
      // A Hermes bytecode frame's column is an offset from zero; a JS engine's columns start at one.
      const zeroBased = /\.(?:js)?bundle$/.test(script)
      const original = originalPositionFor(map, {
        line: Number(lineNumber),
        column: Math.max(0, Number(column) - (zeroBased ? 0 : 1))
      })
      return original.source === null
        ? line
        : `${lead}${original.name ?? fn} (${original.source}:${original.line}:${original.column + 1})`
    })
    .join('\n')
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  const [reportPath, flag, mapsArgument] = process.argv.slice(2)
  if (!reportPath || (flag !== undefined && (flag !== '--maps' || !mapsArgument))) {
    console.error('Usage: pnpm mobile:symbolicate <report.txt> [--maps <directory>]')
    process.exit(2)
  }
  const report = readFileSync(reportPath, 'utf8')
  let directory = mapsArgument
  if (!directory) {
    const release = mapsReleaseFor(report)
    if (!release) {
      console.error('The report names no app version or platform; pass --maps <directory>.')
      process.exit(1)
    }
    directory = downloadMaps(release)
  }
  const pageBuild = field(report, 'Page build')
  const indexPath = join(directory, 'index.json')
  if (pageBuild && existsSync(indexPath)) {
    const { buildId } = JSON.parse(readFileSync(indexPath, 'utf8'))
    if (buildId !== pageBuild) {
      console.error(`These maps are for page build ${buildId}; the report is from ${pageBuild}.`)
      process.exit(1)
    }
  }
  console.log(symbolicateReport(report, findMaps(directory)))
}
