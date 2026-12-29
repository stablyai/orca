import { mkdir, rm, writeFile } from 'node:fs/promises'
import { basename, join, posix } from 'node:path'
import { decode, encode } from '@jridgewell/sourcemap-codec'
import { build } from './rolldown-esbuild-adapter.mjs'

// Beside out/mobile-web, never in it: the phone downloads every file in that tree.
export const MOBILE_WEB_SOURCE_MAP_DIR_NAME = 'mobile-web-sourcemaps'
export const MOBILE_WEB_SOURCE_MAP_INDEX = 'index.json'

const isMap = (path) => path.endsWith('.map')

/** Builds with maps and takes them out of the result, so the rest of the build sees the outputs it always has. */
export async function buildWithSourceMaps(options, chunks) {
  // External: the scripts carry no comment and keep their bytes.
  const result = await build(
    {
      ...options,
      sourcemap: 'external',
      sourcesContent: false
    },
    chunks
  )
  const sourceMaps = new Map(
    result.outputFiles
      .filter((file) => isMap(file.path))
      .map((file) => [basename(file.path, '.map'), file.text])
  )
  const outputs = Object.fromEntries(
    Object.entries(result.metafile.outputs).filter(([output]) => !isMap(output))
  )
  return {
    ...result,
    outputFiles: result.outputFiles.filter((file) => !isMap(file.path)),
    metafile: { ...result.metafile, outputs },
    sourceMaps
  }
}

function position(text, index) {
  const line = text.slice(0, index).split('\n').length - 1
  return { line, column: index - (text.lastIndexOf('\n', index - 1) + 1) }
}

/** Where renaming a chunk's imports changed its length: each import of `from`, and by how much. */
function importRenameEdits(text, renames) {
  const edits = []
  for (const { from, to } of renames) {
    const needle = `/assets/${from}`
    for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + needle.length)) {
      edits.push({ ...position(text, at + needle.length), delta: to.length - from.length })
    }
  }
  return edits
}

// Repo-relative, so a frame reads as a path in the checkout of that release and names no machine.
function repoSourcePath(source, { sourceRoot, projectDir }) {
  const root = projectDir.replaceAll('\\', '/').replace(/\/$/, '')
  // A plugin's virtual module is keyed by the absolute path it wraps; two letters, so a drive is not a namespace.
  const namespaced = /^([a-z-]{2,}):(.*)$/.exec(source.replaceAll('\\', '/'))
  const path = namespaced ? namespaced[2] : posix.normalize(posix.join(sourceRoot, source))
  const inRepo = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
  // A package's files live in the package manager's store, whose path says nothing about the package.
  const packaged = inRepo.lastIndexOf('node_modules/')
  const relative = packaged === -1 ? inRepo : inRepo.slice(packaged)
  return namespaced ? `${namespaced[1]}:${relative}` : relative
}

/** A map for the shipped bytes: the bundler wrote it for the script before its banner went and its imports were renamed. */
function mapForShippedScript(mapText, { file, droppedLines, edits, ...paths }) {
  const map = JSON.parse(mapText)
  const lines = decode(map.mappings).slice(droppedLines)
  for (const [lineIndex, segments] of lines.entries()) {
    const onLine = edits
      .filter((edit) => edit.line === lineIndex)
      .sort((left, right) => left.column - right.column)
    let next = 0
    let shift = 0
    for (const segment of segments) {
      while (next < onLine.length && onLine[next].column <= segment[0]) {
        shift += onLine[next].delta
        next += 1
      }
      segment[0] += shift
    }
  }
  return JSON.stringify({
    ...map,
    file,
    sources: map.sources.map((source) => repoSourcePath(source, paths)),
    mappings: encode(lines)
  })
}

// The bundler mapped each script as it emitted it; shipping drops some banners and renames every import.
/** The maps, or none with a warning: they are published for crash reports, and the page ships without them. */
export function shippedSourceMapsOrNone(...args) {
  try {
    return shippedSourceMaps(...args)
  } catch (error) {
    console.warn(`[mobile-web-source-maps] no maps for this build: ${error.message}`)
    return []
  }
}

function shippedSourceMaps(result, outputFiles, renamed, projectDir) {
  const emitted = new Map(result.outputFiles.map((file) => [basename(file.path), file]))
  const outputImports = new Map(
    Object.entries(result.metafile.outputs).map(([output, { imports }]) => [
      basename(output),
      (imports ?? []).map((entry) => basename(entry.path))
    ])
  )
  return outputFiles.flatMap((file) => {
    const emittedName = basename(file.path)
    const mapText = result.sourceMaps.get(emittedName)
    if (mapText === undefined) {
      return []
    }
    const text = Buffer.from(file.contents).toString('utf8')
    const original = Buffer.from(emitted.get(emittedName).contents).toString('utf8')
    const shipped = renamed.get(emittedName).name
    return [
      {
        name: `${shipped}.map`,
        text: mapForShippedScript(mapText, {
          file: shipped,
          droppedLines: original.split('\n').length - text.split('\n').length,
          // The same imports renameOutputsByContent rewrote.
          edits: importRenameEdits(
            text,
            // The metafile lists an import once per use; the rename rewrote each place once.
            [...new Set(outputImports.get(emittedName) ?? [])]
              .filter((name) => renamed.has(name))
              .map((from) => ({ from, to: renamed.get(from).name }))
          ),
          // The bundler writes sources relative to its outdir, mobile/dist.
          sourceRoot: 'mobile/dist',
          projectDir
        })
      }
    ]
  })
}

/** Maps named for the scripts as shipped, with the build they belong to; for the release, not the phone. */
export async function writeMobileWebSourceMaps({ outDir, sourceMaps: maps, manifest, projectDir }) {
  const { buildId, desktopVersion } = manifest
  const directory = join(outDir, '..', MOBILE_WEB_SOURCE_MAP_DIR_NAME)
  await rm(directory, { recursive: true, force: true })
  if (maps.length === 0) {
    return null
  }
  await mkdir(directory, { recursive: true })
  const root = projectDir.replaceAll('\\', '/').replace(/\/$/, '')
  if (maps.some(({ text }) => text.includes(root))) {
    // Maps are published; the page is not held up for them.
    console.warn('[mobile-web-source-maps] a map names this checkout, so no maps were written')
    return null
  }
  for (const { name, text } of maps) {
    await writeFile(join(directory, name), text)
  }
  await writeFile(
    join(directory, MOBILE_WEB_SOURCE_MAP_INDEX),
    `${JSON.stringify({ buildId, desktopVersion, maps: maps.map(({ name }) => name).sort() }, null, 2)}\n`
  )
  return directory
}
