import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { parse } from 'jsonc-parser'
import {
  resolveTsrsLauncher,
  supportsTsrs
} from '../../typecheck/project-execution/tsrs-typecheck-compiler.mjs'

// The root tsconfig.json's references.
const PROJECTS = ['config/tsconfig.node.json', 'config/tsconfig.web.json']
// A project needs one file; this one imports nothing.
const EMPTY_PROJECT_FILE = 'src/types/build-constants.d.ts'
const AMBIENT_DECLARATION = /^\s*declare (?:global|module)\b/m
// These have a nearer tsconfig.json than the root one.
const OWN_PROJECT = /^(?:src\/packages|mobile|native|docs|cloud)\//
// Linux caps one environment string at 128 KiB.
const MAX_OVERRIDES_BYTES = 100_000
const WRAPPER = path.join(import.meta.dirname, 'tsgolint-with-overrides.mjs')

function lines(root, args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  // git grep exits 1 when nothing matches; a killed git has no status.
  if (result.error || ![0, 1].includes(result.status)) {
    throw result.error ?? new Error(`git ${args[0]} failed: ${result.stderr || result.signal}`)
  }
  return result.stdout.split('\n').filter(Boolean)
}

/** Files that declare types without being imported, so no import leads a program to them. */
function ambientFiles(root) {
  // Fixed strings first: git takes 10x the CPU to run the pattern over the whole tree.
  const mentions = lines(root, [
    'grep',
    // Git refuses --untracked where submodule.recurse is on.
    '--no-recurse-submodules',
    '--untracked',
    '-lF',
    '--no-color',
    '-e',
    'declare global',
    '-e',
    'declare module',
    '--',
    'src/*.ts',
    'src/*.tsx',
    'config/*.ts'
  ])
  return [
    ...lines(root, ['ls-files', '-co', '--exclude-standard', '--', '*.d.ts']),
    ...mentions.filter((file) =>
      AMBIENT_DECLARATION.test(readFileSync(path.join(root, file), 'utf8'))
    )
  ]
}

function tsgolintBinary(root) {
  // Match Oxlint's tsrs backend when injecting local project overrides.
  if (supportsTsrs()) {
    return resolveTsrsLauncher(root, 'tsrs-lint').launcher
  }
  const fromPackage = createRequire(
    createRequire(path.join(root, 'package.json')).resolve('oxlint-tsgolint/package.json')
  )
  const platform = `@oxlint-tsgolint/${process.platform}-${process.arch}/package.json`
  return path.join(path.dirname(fromPackage.resolve(platform)), 'tsgolint')
}

/**
 * Splits `files` into scans. Those the root projects list by name get a program of just themselves and
 * what they import. CI always runs the full projects.
 */
export function typeAwareScanGroups(root, files, env = process.env) {
  const full = [{ files, env }]
  if (env.CI || process.platform === 'win32' || env.ORCA_NARROW_TYPE_AWARE_LINT === '0') {
    return full
  }
  try {
    const binary = tsgolintBinary(root)
    const projects = PROJECTS.map((file) => {
      const config = parse(readFileSync(path.join(root, file), 'utf8'))
      const extension = config.compilerOptions?.allowJs ? /\.[cm]?[jt]sx?$/ : /\.[cm]?tsx?$/
      const patterns = config.include.map((pattern) => path.posix.join('config', pattern))
      return {
        file,
        config,
        includes: (name) =>
          extension.test(name) &&
          patterns.some((pattern) => name === pattern || path.posix.matchesGlob(name, pattern))
      }
    })
    const narrow = files.filter(
      (file) => !OWN_PROJECT.test(file) && projects.some(({ includes }) => includes(file))
    )
    if (!existsSync(binary) || narrow.length === 0) {
      return full
    }
    const ambient = ambientFiles(root)
    const claimed = new Set()
    const overrides = JSON.stringify(
      Object.fromEntries(
        projects.map(({ file, config, includes }) => {
          // Tsgolint uses the first referenced project that has the file.
          const own = narrow.filter((name) => !claimed.has(name) && includes(name))
          own.forEach((name) => claimed.add(name))
          const roots =
            own.length > 0 ? [...own, ...ambient.filter(includes)] : [EMPTY_PROJECT_FILE]
          const names = [...new Set(roots)].map((name) => path.join(root, name))
          return [path.join(root, file), JSON.stringify({ ...config, include: [], files: names })]
        })
      )
    )
    if (Buffer.byteLength(overrides) > MAX_OVERRIDES_BYTES) {
      return full
    }
    const rest = files.filter((file) => !narrow.includes(file))
    return [
      {
        files: narrow,
        env: {
          ...env,
          OXLINT_TSGOLINT_PATH: WRAPPER,
          ORCA_TSGOLINT_BINARY: binary,
          ORCA_TSGOLINT_OVERRIDES: overrides
        }
      },
      ...(rest.length > 0 ? [{ files: rest, env }] : [])
    ]
  } catch {
    return full
  }
}
