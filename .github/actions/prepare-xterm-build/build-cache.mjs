import { hash } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import {
  restoreSharedOutput,
  saveSharedOutput
} from '../../../src/packages/xterm/scripts/shared-output-cache.mjs'
import { BUNDLE_FILES } from '../../../src/packages/xterm/scripts/xterm-bundles.mjs'

const staging = join(process.env.RUNNER_TEMP, 'xterm-build')
const build = join(staging, 'build')
const manifest = join(staging, 'manifest.json')
const inputs = process.env.INPUTS

function describeBuild() {
  if (!lstatSync(build).isDirectory()) {
    throw new Error('Missing xterm build')
  }
  const required = new Set([
    ...BUNDLE_FILES,
    'headless/typings/xterm-headless.d.ts',
    'headless/source/tsconfig.json',
    'addons/addon-serialize/source/tsconfig.json',
    'addons/addon-unicode11/source/tsconfig.json'
  ])
  const files = []
  for (const entry of readdirSync(build, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) {
      continue
    }
    const path = join(entry.parentPath, entry.name)
    const name = relative(build, path).split(sep).join('/')
    if (!entry.isFile()) {
      throw new Error(`Invalid xterm file: ${name}`)
    }
    const bytes = readFileSync(path)
    if (bytes.length) {
      required.delete(name)
    }
    files.push([name, hash('sha256', bytes)])
  }
  if (required.size) {
    throw new Error(`Incomplete xterm build: ${[...required].join(', ')}`)
  }
  return JSON.stringify(files.sort())
}

if (process.argv[2] === 'seed') {
  mkdirSync(staging)
  if (!restoreSharedOutput(inputs, build)) {
    throw new Error('No finished xterm build to share')
  }
  writeFileSync(manifest, describeBuild())
} else {
  if (!lstatSync(manifest).isFile() || describeBuild() !== readFileSync(manifest, 'utf8')) {
    throw new Error('Cached xterm output does not match the manifest')
  }
  saveSharedOutput(inputs, build)
}
