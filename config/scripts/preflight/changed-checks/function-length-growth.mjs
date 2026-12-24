import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const CONFIG_PATH = 'config/oxlint-function-length.json'
const CAP = 200
// Room for a small fix, counted from the function's own length so none sits one line from failing.
const ALLOWANCE = 25
// The config's max is 0 so oxlint reports every length; batches bound that output.
const FILES_PER_SCAN = 500
const TEST_OR_GENERATED =
  /(?:^|\/)(?:tests|__tests__|__fixtures__|test-support)\/|\.(?:test|spec|generated)\.|[.-](?:fixtures?|test-support|test-harness)\./
// `const Name: Type = memo(` or `name: ` right before a function; oxlint leaves those unnamed.
const ASSIGNED_NAME = /([\w$]+)\s*(?::[^;{}=]*=|[=:])\s*(?:[\w$.]+(?:<[^()]*>)?\(\s*)*$/

function readFunctions(directory, files, scan) {
  const functions = []
  for (let start = 0; start < files.length; start += FILES_PER_SCAN) {
    const sources = new Map()
    for (const { filename, labels, message } of scan(
      files.slice(start, start + FILES_PER_SCAN),
      directory
    )) {
      const lines = Number(/too many lines \((\d+)\)/.exec(message)?.[1])
      if (!lines) {
        throw new Error(`Unexpected function-length diagnostic in ${filename}: ${message}`)
      }
      if (!sources.has(filename)) {
        sources.set(filename, readFileSync(path.resolve(directory, filename)))
      }
      const source = sources.get(filename)
      const { offset, length, line } = labels[0].span
      const preceding = source.toString('utf8', Math.max(0, offset - 200), offset)
      functions.push({
        filename,
        line,
        name: /`([^`]+)`/.exec(message)?.[1] ?? ASSIGNED_NAME.exec(preceding)?.[1] ?? null,
        lines,
        text: source.toString('utf8', offset, offset + length)
      })
    }
  }
  return functions
}

/**
 * Functions the change made too long. Names match across all changed files, so file renames and
 * moves keep their history. Same-named (or unnamed) ones pair longest first, so shrinking never fails.
 */
export function findGrownFunctions(before, now) {
  // A short unnamed function cannot be told apart, so it is no evidence of an earlier length.
  const earlier = Map.groupBy(
    before.filter(({ name, lines }) => name || lines > CAP - ALLOWANCE),
    ({ name }) => name
  )
  const edited = now.filter(({ name, text }) => {
    const untouched = earlier.get(name)?.findIndex((fn) => fn.text === text) ?? -1
    if (untouched !== -1) {
      earlier.get(name).splice(untouched, 1)
    }
    return untouched === -1
  })
  const longestFirst = (a, b) => b.lines - a.lines
  earlier.forEach((functions) => functions.sort(longestFirst))
  const paired = edited
    .sort(longestFirst)
    .map((fn) => ({ ...fn, was: earlier.get(fn.name)?.shift()?.lines ?? 0 }))

  // Lines cut from long functions may land in new ones: a split or a function rename is not growth.
  let cut = [...earlier.values()]
    .flat()
    .reduce((sum, fn) => sum + (fn.lines > CAP ? fn.lines : 0), 0)
  for (const { was, lines } of paired) {
    cut += was > CAP ? Math.max(0, was - lines) : 0
  }
  return paired.filter(({ was, lines }) => {
    if (lines <= CAP || lines - was <= ALLOWANCE) {
      return false
    }
    if (was || lines > cut + ALLOWANCE) {
      return true
    }
    cut -= lines
    return false
  })
}

/** Lengths at the change's base come from linting a scratch copy of its base sources. */
export function scanFunctionGrowth({ root, files, baseSources, runOxlintScan }) {
  const scan = (paths, directory) =>
    runOxlintScan(
      root,
      {
        label: 'function length',
        args: ['--config', path.join(root, CONFIG_PATH), '--disable-nested-config']
      },
      paths,
      directory
    )
  const now = readFunctions(
    root,
    files.filter((file) => !TEST_OR_GENERATED.test(file) && existsSync(path.join(root, file))),
    scan
  )
  if (!now.some(({ lines }) => lines > CAP)) {
    return []
  }
  const baseRoot = mkdtempSync(path.join(tmpdir(), 'orca-function-length-'))
  try {
    const baseFiles = baseSources.filter(({ file }) => !TEST_OR_GENERATED.test(file))
    for (const { file, source } of baseFiles) {
      mkdirSync(path.dirname(path.join(baseRoot, file)), { recursive: true })
      writeFileSync(path.join(baseRoot, file), source)
    }
    const before = readFunctions(
      baseRoot,
      baseFiles.map(({ file }) => file),
      scan
    )
    return findGrownFunctions(before, now).map(({ filename, line, name, lines, was }) => ({
      filename,
      code: 'function-length',
      message: `${name ? `\`${name}\`` : 'This unnamed function'} is ${lines} code lines, ${was ? `was ${was}` : 'new in this change'}. The cap is ${CAP}; one already near or over it may grow by up to ${ALLOWANCE}. Extract a hook, section component or helper.`,
      labels: [{ span: { line } }]
    }))
  } finally {
    rmSync(baseRoot, { recursive: true, force: true })
  }
}
