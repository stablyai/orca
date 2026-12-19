// Turns the frames of an Orca Mobile crash report into source files and lines.
// Usage: pnpm mobile:symbolicate <report.txt> [--maps <directory>]
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping'
import { runProcessSync } from '@orca/process-host'
import { isDirectInvocation } from '../tool-invocation/script-entry-detection.mjs'

const REPO = 'stablyai/orca'
// "- error_stack: at fn (script:1:2)" opens a stack; "at fn (script:1:2)" lines continue it.
const FRAME = /^(\s*(?:- (\w+): )?at )(.*?) \(([^()\s]+):(\d+):(\d+)\)\s*$/
// A version becomes a release tag and a directory name; nothing else may.
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/
const BUILD = /^\d+$/

function field(report, label) {
  const line = report.split('\n').find((candidate) => candidate.startsWith(`${label}: `))
  return line ? line.slice(label.length + 2).trim() : null
}

/** The release that holds a report's maps: the desktop's for a page crash, the app's otherwise. */
export function mapsReleaseFor(report) {
  if (field(report, 'Source') === 'mobile-page') {
    // A page's frames are the desktop's; the app's maps would resolve none of them.
    const desktopVersion = field(report, 'Desktop version') ?? ''
    if (!VERSION.test(desktopVersion)) {
      return null
    }
    const tag = `v${desktopVersion}`
    return { tag, asset: `orca-mobile-page-sourcemaps-${tag}.zip` }
  }
  // "0.0.40 (212)": the version names the release, the build the asset.
  const app = /^(\S+) \((\S+)\)$/.exec(field(report, 'App version') ?? '')
  const platform = (field(report, 'Platform') ?? '').split(' ')[0]
  if (
    !app ||
    !VERSION.test(app[1]) ||
    !BUILD.test(app[2]) ||
    (platform !== 'android' && platform !== 'ios')
  ) {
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
  let stack = null
  const lines = report.split('\n').map((line) => {
    const match = FRAME.exec(line)
    stack = match ? (match[2] ?? stack) : null
    const map = match ? traceMap(match[4]) : null
    if (!map) {
      return { line, stack }
    }
    // A Hermes bytecode frame's column is an offset from zero; a JS engine's columns start at one.
    const zeroBased = /\.(?:js)?bundle$/.test(match[4])
    const original = originalPositionFor(map, {
      line: Number(match[5]),
      column: Math.max(0, Number(match[6]) - (zeroBased ? 0 : 1))
    })
    return { line, stack, lead: match[1], fn: match[3], opens: match[2] !== undefined, original }
  })
  return lines
    .map(({ line, stack: kind, lead, fn, original }, index) => {
      if (!original || original.source === null) {
        return line
      }
      // A map names what is called at a position, so a frame's own function is named where the
      // frame below called it. A component stack lists definitions, not calls: its names stay.
      const caller = lines[index + 1]
      const name =
        kind !== 'component_stack' && caller?.original && !caller.opens
          ? (caller.original.name ?? fn)
          : fn
      return `${lead}${name} (${original.source}:${original.line}:${original.column + 1})`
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
      console.error(
        'The report names no release whose maps can be downloaded (a page crash needs its desktop version); pass --maps <directory>.'
      )
      process.exit(1)
    }
    directory = downloadMaps(release)
  }
  const pageBuild = field(report, 'Page build')
  const indexPath = join(directory, 'index.json')
  if (pageBuild && existsSync(indexPath)) {
    const { buildId } = JSON.parse(readFileSync(indexPath, 'utf8'))
    if (buildId !== pageBuild) {
      // Maps are named by their script's content, so another build's resolve only what it shares.
      console.error(`These maps are for page build ${buildId}; the report is from ${pageBuild}.`)
    }
  }
  const symbolicated = symbolicateReport(report, findMaps(directory))
  console.log(symbolicated)
  if (symbolicated === report) {
    console.error('No frame was resolved: these maps cover none of the scripts the report names.')
  }
}
