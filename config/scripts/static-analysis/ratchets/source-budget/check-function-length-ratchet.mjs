import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { resolveOxlintInvocation } from '../../../tool-invocation/oxlint-cli-invocation.mjs'
import { runCountRatchet } from '../../ratchet-baseline/ratchet-baseline.mjs'

const CONFIG_PATH = 'config/oxlint-function-length.json'
const RULE = 'eslint(max-lines-per-function)'
const SOURCE_ROOTS = ['src', 'mobile', 'native', 'config']
const STEP = 25
const TEST_OR_GENERATED =
  /(?:^|\/)(?:__tests__|__fixtures__|test-support)\/|\.(?:test|spec|generated)\.|[.-](?:fixtures?|test-support|test-harness)\./

/** Functions over the cap per `file:function`, longest first; oxlint leaves arrow functions unnamed, so a row can hold several. */
function longFunctions(diagnostics) {
  const rows = new Map()
  for (const { code, filename, labels, message } of diagnostics) {
    const lines = Number(/too many lines \((\d+)\)/.exec(message)?.[1])
    if (code !== RULE || !lines) {
      throw new Error(`Unexpected oxlint diagnostic in ${filename}: ${code} ${message}`)
    }
    const file = filename.replaceAll('\\', '/')
    if (TEST_OR_GENERATED.test(file)) {
      continue
    }
    const name = /`([^`]+)`/.exec(message)?.[1].replace(/\s+/g, '_') ?? '(anonymous)'
    const key = `${file}:${name}`
    rows.set(key, [...(rows.get(key) ?? []), { lines, at: labels[0].span.line }])
  }
  for (const functions of rows.values()) {
    functions.sort((a, b) => b.lines - a.lines)
  }
  return rows
}

function collectLongFunctions(root) {
  const { command, prefixArgs } = resolveOxlintInvocation(root)
  const args = ['--config', CONFIG_PATH, '--disable-nested-config', '--format', 'json']
  // Not execFileSync: oxlint exits 1 whenever it reports a function.
  const result = spawnSync(command, [...prefixArgs, ...args, ...SOURCE_ROOTS], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true
  })
  if (result.error) {
    throw result.error
  }
  if (!result.stdout.startsWith('{')) {
    throw new Error(`oxlint produced no JSON: ${result.stdout}${result.stderr}`)
  }
  return longFunctions(JSON.parse(result.stdout).diagnostics)
}

export function functionLengthRatchet(root) {
  const rows = collectLongFunctions(root)
  return {
    name: 'function-length',
    baselinePath: 'config/function-length-baseline.txt',
    header: [
      `# Functions over 200 code lines: <allowed lines, in steps of ${STEP}> <file>:<function>.`,
      '# This is a RATCHET: rows may only shrink. Split the function; do not add or raise a row.',
      '# Prune after a fix or file rename: pnpm check:function-length-ratchet --prune'
    ],
    // Rounded up, so a small fix fits and a small trim needs no baseline edit.
    collect: () =>
      new Map([...rows].map(([key, [longest]]) => [key, Math.ceil(longest.lines / STEP) * STEP])),
    unit: `lines (rounded up to ${STEP})`,
    detail: (key) =>
      `Code lines: ${rows
        .get(key)
        .map(({ lines, at }) => `${lines} (starts at line ${at})`)
        .join(', ')}.`,
    fix: [
      'A function may have at most 200 code lines (no blanks or comments); one already longer may not',
      'outgrow its row. Extract a hook, section component or helper instead of raising the row.',
      'If you only renamed the function or moved it to another file, edit its row by hand.'
    ]
  }
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(functionLengthRatchet(root), root, arg)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
