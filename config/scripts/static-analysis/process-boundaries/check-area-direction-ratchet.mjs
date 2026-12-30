import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseSync, Visitor } from 'rolldown/utils'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import { trackedSourceEntries } from '../ratchet-baseline/ratchet-baseline.mjs'

// Each area runs in another process or on another device, or is type-checked without the others.
// Type-only imports count too: one such line put 56 files of src/main into the phone's type check.

/** Tests may import across areas. In mobile/, other test support may not: the phone's type check reads it. */
const TEST_FILE =
  /\.(?:test|spec|bench|eval|test-fixture)\.tsx?$|^src\/.*(?:\/testing\/[^/]*|-test)-fixture\.tsx?$/
const AREA = /^(?:src\/(shared|main|preload|renderer|cli|packages)|(mobile))\//
/** `typesFrom` areas may be imported for their types. */
const RULES = {
  shared: {
    forbidden: ['main', 'preload', 'renderer', 'cli', 'mobile'],
    advice:
      'src/shared is for types and pure logic that several processes use. Move what this file needs into src/shared, pass it in as a parameter, or move this file to the one process that runs it.'
  },
  main: {
    forbidden: ['preload', 'renderer', 'cli', 'mobile'],
    advice:
      'src/main also runs on hosts without a window. Move what both sides need to src/shared; to make the window do something, send it an event.'
  },
  preload: {
    forbidden: ['main', 'renderer', 'cli', 'mobile'],
    advice:
      'src/preload only passes calls on. Move types and constants that both sides need to src/shared, and logic to src/main behind an IPC or RPC call.'
  },
  renderer: {
    forbidden: ['main', 'preload', 'cli', 'mobile'],
    typesFrom: ['preload'],
    advice:
      'The renderer reaches main through an RPC method or window.api. Move what both sides need to src/shared. From src/preload, take only types, with `import type`.'
  },
  cli: {
    forbidden: ['preload', 'renderer', 'mobile'],
    advice: 'Move what both sides need to src/shared.'
  },
  mobile: {
    forbidden: ['main', 'preload', 'renderer', 'cli'],
    advice:
      'The phone talks to a host over RPC. Move the message types and pure logic that both sides need to src/shared.'
  },
  packages: {
    forbidden: ['shared', 'main', 'preload', 'renderer', 'cli', 'mobile'],
    advice:
      'A package knows nothing about the app that uses it. Pass in what it needs, or move the code out of src/packages.'
  }
}

/** A path that ends in `/` stands for the whole folder. */
const EXCEPTIONS = [
  {
    from: 'src/main/browser/extensions/profile-sessions/browser-extension-offscreen-media-guard.ts',
    to: 'src/preload/browser/extensions/documents/browser-extension-offscreen-media-stub',
    why: 'main injects this function into extension pages, where it runs like a preload script'
  },
  {
    from: 'src/main/browser/guest-lifecycle/browser-guest-shared-worker-guard.ts',
    to: 'src/preload/browser/workers/browser-guest-shared-worker-guard',
    why: 'main injects into frames the same function that preload installs in pages'
  },
  {
    from: 'src/main/',
    to: 'src/renderer/src/i18n/locales/',
    why: 'translations are data that main reads too'
  },
  {
    from: 'src/renderer/src/runtime/usage-analytics/runtime-usage-provider-api.ts',
    to: 'src/preload/usage/usage-provider-api',
    why: 'builds the same API over RPC, for the web client and for remote hosts'
  },
  {
    from: 'src/shared/remote-runtime/host-store/runtime-environment-store-worker-client.ts',
    to: 'src/main/worker-threads/worker-thread-entry-path',
    why: 'main and `orca serve` start this worker; the renderer never loads the file'
  },
  {
    from: 'src/shared/remote-runtime/host-store/runtime-environment-store-worker-client.ts',
    to: 'src/main/worker-threads/worker-thread-spawn',
    why: 'main and `orca serve` start this worker; the renderer never loads the file'
  },
  {
    from: 'src/shared/remote-runtime/host-store/runtime-environment-store-worker-entry.ts',
    to: 'src/main/worker-threads/worker-send-ledger',
    why: 'the worker above reports its large messages as every other worker does'
  },
  {
    from: 'src/packages/orca-mcp/src/',
    to: 'src/shared/',
    why: 'standalone MCP CLI bundles Orca shared E2EE pairing/RPC client and outbound-webhook contracts'
  }
]

// Parsing every file takes ten times as long, so only those with a quoted path into a forbidden area are parsed.
const QUOTED_PATH = /['"`](?=((?:\.|#shared\/|@\/|@renderer\/|@orca\/test-host\/)[^'"`\n]*))/g

function areaOf(file) {
  const match = AREA.exec(file)
  return match?.[1] ?? match?.[2]
}

function isCheckedSource(file) {
  return Boolean(areaOf(file)) && /\.tsx?$/.test(file) && !TEST_FILE.test(file)
}

/** mobile/ has its own aliases: `@/` stays inside it, and `@orca/test-host/` is this repo's `src/`. */
function mobileImportPath(file, specifier) {
  if (specifier.startsWith('@orca/test-host/')) {
    return specifier.replace('@orca/test-host/', 'src/')
  }
  return specifier.startsWith('.') ? sourceImportPath(file, specifier) : null
}

/** The path that `specifier` names in `file` and its area, if `file` may not import from there. */
function forbiddenTarget(file, specifier) {
  // The type checker also resolves a path written with backslashes.
  const path = specifier.replaceAll(/\\+/g, '/')
  const resolve = file.startsWith('mobile/') ? mobileImportPath : sourceImportPath
  const to = resolve(file, path)?.replace(/\.[jt]sx?$/, '')
  const area = to && areaOf(`${to}/`)
  return RULES[areaOf(file)].forbidden.includes(area) ? { to, area } : null
}

const isImportMeta = (node) => node?.type === 'MetaProperty' && node.meta.name === 'import'

/** What a file loads or takes types from, as `{ source, typeOnly }`; `source` is the path's node. */
function moduleRequests(file, text) {
  const { program, errors } = parseSync(file, text)
  if (errors.length > 0) {
    throw new Error(`Cannot parse ${file}, so its imports cannot be checked.`)
  }
  const requests = []
  const add = (source, typeOnly = false) => requests.push({ source, typeOnly })
  const addStatement = ({ source, specifiers = [], importKind, exportKind }) => {
    const kind = importKind ?? exportKind
    const namesOnlyTypes =
      specifiers.length > 0 &&
      specifiers.every((name) => (name.importKind ?? name.exportKind) === 'type')
    add(source, kind === 'type' || namesOnlyTypes)
  }
  new Visitor({
    ImportDeclaration: addStatement,
    ExportNamedDeclaration: addStatement,
    ExportAllDeclaration: addStatement,
    TSImportType: ({ source }) => add(source, true),
    TSImportEqualsDeclaration: ({ moduleReference, importKind }) =>
      add(moduleReference.expression, importKind === 'type'),
    ImportExpression: ({ source }) => add(source),
    CallExpression: ({ callee, arguments: args }) => {
      const loads =
        callee.name === 'require' ||
        (isImportMeta(callee.object) && callee.property.name === 'glob')
      if (loads) {
        const paths = args[0]?.type === 'ArrayExpression' ? args[0].elements : [args[0]]
        paths.forEach((path) => add(path))
      }
    },
    NewExpression: ({ callee, arguments: args }) => {
      if (callee.name === 'URL' && isImportMeta(args[1]?.object)) {
        add(args[0])
      }
    }
  }).visit(program)
  return requests
}

/** Imports of `file` that its area may not have, as `{ file, line, to }`. */
function forbiddenImports(file, text) {
  if (![...text.matchAll(QUOTED_PATH)].some(([, path]) => forbiddenTarget(file, path))) {
    return []
  }
  const { typesFrom = [] } = RULES[areaOf(file)]
  return moduleRequests(file, text).flatMap(({ source, typeOnly }) => {
    const specifier = source?.value ?? source?.quasis?.[0].value.cooked
    const target = typeof specifier === 'string' ? forbiddenTarget(file, specifier) : null
    if (!target || (typeOnly && typesFrom.includes(target.area))) {
      return []
    }
    return [{ file, line: text.slice(0, source.start).split('\n').length, to: target.to }]
  })
}

const covers = (allowed, path) =>
  allowed.endsWith('/') ? path.startsWith(allowed) : path === allowed

function exceptionFor({ file, to }) {
  return EXCEPTIONS.find((exception) => covers(exception.from, file) && covers(exception.to, to))
}

export function main(root = process.cwd()) {
  const used = new Set()
  const failures = []
  let count = 0
  for (const [file, text] of trackedSourceEntries(root, ['src', 'mobile'], isCheckedSource)) {
    count++
    for (const found of forbiddenImports(file, text)) {
      const exception = exceptionFor(found)
      if (exception) {
        used.add(exception)
      } else {
        failures.push(found)
      }
    }
  }
  for (const { file, line, to } of failures) {
    const area = areaOf(file)
    console.error(
      `::error file=${file},line=${line}::${area} may not import ${areaOf(`${to}/`)}: ${file}:${line} imports ${to}.\n  ${RULES[area].advice}`
    )
  }
  const unused = EXCEPTIONS.filter((exception) => !used.has(exception))
  for (const { from, to } of unused) {
    console.error(`::error::No longer needed, so delete it from EXCEPTIONS: ${from} -> ${to}`)
  }
  if (failures.length + unused.length > 0) {
    console.error(
      '\nThe allowed directions are RULES in config/scripts/static-analysis/process-boundaries/check-area-direction-ratchet.mjs. If an import must stay, add it to EXCEPTIONS there and say why.'
    )
    return 1
  }
  console.log(
    `area-direction OK — ${count} files, ${EXCEPTIONS.length} named exceptions, no other import against the allowed directions.`
  )
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main()
}
