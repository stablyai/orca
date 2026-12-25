import { existsSync, readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  listTrackedFiles,
  readTrackedSources,
  stripComments
} from '../ratchet-baseline/ratchet-baseline.mjs'
import { ANY_NAME } from './module-export-facts.mjs'
import { createSourceModuleResolver } from './source-module-resolver.mjs'

const SOURCE = /\.[cm]?[jt]sx?$/
const GUARDED = /^(?:src|mobile)\//

// Read by something this scan cannot see, or offered as a set.
const NOT_GUARDED = [
  /\.d\.[cm]?ts$|\.generated\.ts$|\.config\.[cm]?[jt]s$/,
  // Vite globs fixtures; Expo Router and Metro find routes and stubs by path.
  /\.fixture\.tsx?$|^mobile\/app\/|^mobile\/scripts\/expo-router-ctx\./,
  /lowlight-unused-all-stub\.js$/,
  // Component libraries keep every part of a primitive.
  /^src\/renderer\/src\/components\/ui\/|^mobile\/src\/ui\//,
  // Plugins import these modules' built output; Node calls the loader hooks.
  /^src\/shared\/plugins\/declarative\/(?:runtime\/orca-module|testing\/orca-testing)\.ts$/,
  /\/plugin-test-hooks\.ts$/,
  // Never run: the compiler checks them.
  /compile-fence\.ts$|\/recorder-fixture-shape\.ts$/
]

// Metro and the mobile web build swap `foo.ts` for these, so they must offer the same exports.
const PLATFORM_VARIANT = /\.(?:web|native|ios|android)(?=\.[jt]sx?$)/
const WORKERS = 4
const BATCH = 250

async function readFacts(root, files) {
  const facts = new Map()
  let next = 0
  const run = () =>
    new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./module-export-facts-worker.mjs', import.meta.url), {
        workerData: { root }
      })
      const send = () => {
        if (next >= files.length) {
          resolve(worker.terminate())
          return
        }
        worker.postMessage(files.slice(next, (next += BATCH)))
      }
      worker.on('error', reject)
      worker.on('message', (entries) => {
        for (const [file, value] of entries) {
          facts.set(file, value)
        }
        send()
      })
      send()
    })
  await Promise.all(Array.from({ length: Math.min(WORKERS, availableParallelism()) }, run))
  return facts
}

/** Every tracked JavaScript and TypeScript file: its exports, and the files its reads resolve to. */
export async function readModuleGraph(root) {
  const tracked = listTrackedFiles(root, []).filter((file) => existsSync(path.join(root, file)))
  const files = tracked.filter((file) => SOURCE.test(file))
  const resolve = createSourceModuleResolver(
    new Set(files),
    readTrackedSources(root, ['package.json', '**/package.json'])
  )
  const modules = new Map()
  for (const [file, { exports, uses, stars }] of await readFacts(root, files)) {
    modules.set(file, {
      exports,
      uses: uses.map(([specifier, name]) => [resolve(file, specifier), name]),
      stars: stars.map((specifier) => resolve(file, specifier))
    })
  }
  return modules
}

function platformVariants(modules) {
  const variants = new Map()
  for (const file of modules.keys()) {
    const plain = file.replace(PLATFORM_VARIANT, '')
    if (plain === file) {
      continue
    }
    const base = [plain, plain.replace(/x$/, ''), `${plain}x`].find((name) => modules.has(name))
    variants.set(base, [...(variants.get(base) ?? []), file])
  }
  return variants
}

/** file -> names other files read from it. `export *` and platform variants pass a read on. */
export function readNames(modules) {
  const names = new Map([...modules.keys()].map((file) => [file, new Set()]))
  const variants = platformVariants(modules)
  const read = (file, name) => {
    const known = names.get(file)
    if (!known || known.has(name)) {
      return
    }
    known.add(name)
    for (const variant of variants.get(file) ?? []) {
      read(variant, name)
    }
    const { exports, stars } = modules.get(file)
    if (name === ANY_NAME || !exports.some((entry) => entry.name === name)) {
      for (const target of stars) {
        read(target, name)
      }
    }
  }
  for (const [file, { uses }] of modules) {
    for (const [target, name] of uses) {
      if (target !== file) {
        read(target, name)
      }
    }
  }
  return names
}

/** Build scripts name exports inside the source text they bundle, so any word there counts as a read. */
function namesInTooling(root) {
  const words = new Set()
  for (const text of readTrackedSources(root, ['config', '.github'], (file) =>
    SOURCE.test(file)
  ).values()) {
    for (const word of text.match(/[A-Za-z_$][\w$]*/g) ?? []) {
      words.add(word)
    }
  }
  return words
}

function isReadInOwnFile(text, { name, local }) {
  const word = (local ?? name).replace(/\$/g, '\\$&')
  const mentions = text.match(new RegExp(String.raw`(?<![\w$])${word}(?![\w$])`, 'g')) ?? []
  // `import { x }` with `export { x }` mentions a re-export twice.
  return mentions.length > (local === null ? 2 : 1)
}

/** Exports in src/ and mobile/ that no file reads, their own included: [{ file, name }]. */
export async function findUnusedExports(root) {
  const modules = await readModuleGraph(root)
  const names = readNames(modules)
  const tooling = namesInTooling(root)
  const unused = []
  for (const [file, { exports }] of modules) {
    const known = names.get(file)
    if (
      !GUARDED.test(file) ||
      known.has(ANY_NAME) ||
      NOT_GUARDED.some((pattern) => pattern.test(file))
    ) {
      continue
    }
    const candidates = exports.filter(({ name }) => !known.has(name) && !tooling.has(name))
    if (candidates.length === 0) {
      continue
    }
    const text = stripComments(readFileSync(path.join(root, file), 'utf8'))
    unused.push(
      ...candidates
        .filter((entry) => !isReadInOwnFile(text, entry))
        .map(({ name }) => ({ file, name }))
    )
  }
  return unused
}
