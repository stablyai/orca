import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EngineBuild } from './protocol'

const FIELDS = ['version', 'commit', 'commitTime', 'builtAt'] as const

/** Keeps only string fields, so a hand-edited or partial stamp never breaks `/connect`. */
export function parseEngineBuild(value: unknown): EngineBuild | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const build: EngineBuild = {}
  for (const field of FIELDS) {
    const text: unknown = Reflect.get(value, field)
    if (typeof text === 'string' && text.trim()) {
      build[field] = text.trim()
    }
  }
  return Object.keys(build).length > 0 ? build : undefined
}

/** `dist/build-info.json`, written by scripts/write-build-info.mjs; absent when run from source. */
export function readEngineBuild(
  file = join(__dirname, '..', 'build-info.json')
): EngineBuild | undefined {
  try {
    return parseEngineBuild(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return undefined
  }
}

/** Read once: a rebuild while the service runs does not change the code it has loaded. */
let loaded: { build: EngineBuild | undefined } | undefined
export function runningEngineBuild(): EngineBuild | undefined {
  loaded ??= { build: readEngineBuild() }
  return loaded.build
}
