import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

/** `--aot-order` / `--aot-record-order` were introduced in Bun 1.5.0. */
export function supportsBunAotOrder(bunExecutable, cwd) {
  const res = spawnSync(bunExecutable, ['--version'], { cwd, encoding: 'utf8' })
  if (res.error || res.status !== 0) {
    return false
  }
  const match = /^(\d+)\.(\d+)\./.exec(res.stdout.trim())
  if (!match) {
    return false
  }
  const major = Number(match[1])
  const minor = Number(match[2])
  return major > 1 || (major === 1 && minor >= 5)
}

/** A recording runs about 6,200; one without the terminal session has about 4,500. */
const MIN_DESKTOP_ORDER_FUNCTIONS = 5_500

/** Bun ignores a list it can't read, so without this a damaged one costs memory in silence. */
export function assertUsableDesktopOrder(filePath) {
  const list = readFileSync(filePath, 'utf8')
  const functions = list.match(/^F \d+ \d+ [a-z]\d+ - \d+:\d+\r?$/gm)?.length ?? 0
  if (!/^aot-order v1\r?\n/.test(list) || functions < MIN_DESKTOP_ORDER_FUNCTIONS) {
    throw new Error(
      `${filePath} is damaged or incomplete (${functions} functions, expected ${MIN_DESKTOP_ORDER_FUNCTIONS} or more).`
    )
  }
}

function isPortableOrderPath(value) {
  return (
    value.length > 0 &&
    !value.startsWith('..') &&
    !value.startsWith('/') &&
    !value.startsWith('\\') &&
    !/^[A-Za-z]:[\\/]/.test(value)
  )
}

/**
 * Merge one or more Bun `aot-order v1` profiles into a single portable order file.
 * Strips machine-specific paths outside the repo (`../...` pnpm store links, absolute paths)
 * while keeping repo-relative (`src/...`, `config/...`) and runtime (`node:...`, `internal:...`)
 * modules so one Linux-recorded profile works cleanly across Linux, macOS, and Windows.
 */
export function mergePortableAotOrderFiles(inputPaths, outputPath) {
  const modToId = new Map()
  const entries = new Set()
  const seenFuncs = new Set()
  const out = ['aot-order v1']

  for (const filePath of inputPaths) {
    if (!existsSync(filePath)) {
      continue
    }
    const localIdToPath = new Map()
    const lines = readFileSync(filePath, 'utf8').split(/\r?\n/)
    for (const line of lines) {
      if (line.startsWith('E ')) {
        const entry = line.slice(2)
        if (isPortableOrderPath(entry) && !entries.has(entry)) {
          entries.add(entry)
          out.push(line)
        }
      } else if (line.startsWith('M ')) {
        const spaceIdx = line.indexOf(' ', 2)
        if (spaceIdx === -1) {
          continue
        }
        const localId = line.slice(2, spaceIdx)
        const modPath = line.slice(spaceIdx + 1)
        if (!isPortableOrderPath(modPath)) {
          continue
        }
        localIdToPath.set(localId, modPath)
        if (!modToId.has(modPath)) {
          const globalId = String(modToId.size)
          modToId.set(modPath, globalId)
          out.push(`M ${globalId} ${modPath}`)
        }
      } else if (line.startsWith('F ')) {
        const spaceIdx = line.indexOf(' ', 2)
        if (spaceIdx === -1) {
          continue
        }
        const localId = line.slice(2, spaceIdx)
        const modPath = localIdToPath.get(localId)
        if (!modPath) {
          continue
        }
        const globalId = modToId.get(modPath)
        // Use the v1 position fallback because unrelated edits can change minified names and hashes.
        const location = line
          .slice(spaceIdx + 1)
          .replace(/^(\d+ [a-z]\d+) (?:-|\d+) (\d+:\d+)(?: .*)?$/, '$1 - $2')
        const remapped = `F ${globalId} ${location}`
        if (!seenFuncs.has(remapped)) {
          seenFuncs.add(remapped)
          out.push(remapped)
        }
      }
    }
  }

  if (seenFuncs.size === 0) {
    throw new Error(`No portable AOT order entries were recorded from: ${inputPaths.join(', ')}`)
  }
  writeFileSync(outputPath, `${out.join('\n')}\n`)
  return { lineCount: out.length, moduleCount: modToId.size, functionCount: seenFuncs.size }
}
