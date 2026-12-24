import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
const WAY_OUT = '// oxlint-disable-next-line max-lines-per-function -- <reason>'

/** Name of a function oxlint left unnamed: `const Name: Type = memo(`, `name = ` or `name: ` before it. */
function assignedName(precedingSource) {
  let preceding = precedingSource.trimEnd()
  const wrapperCall = /[\w$.]+(?:<[^()]*>)?\($/
  while (wrapperCall.test(preceding)) {
    preceding = preceding.replace(wrapperCall, '').trimEnd()
  }
  const match =
    /.*\b(?:const|let|var)\s+([\w$]+)[^=]*=$/s.exec(preceding) ?? /([\w$]+)\s*[=:]$/.exec(preceding)
  return match?.[1] ?? null
}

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
        continue // A parse error, which the other scans report.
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
        name: /`([^`]+)`/.exec(message)?.[1] ?? assignedName(preceding),
        lines,
        text: source.toString('utf8', offset, offset + length).replaceAll('\r\n', '\n')
      })
    }
  }
  return functions
}

/** Functions with the same text on both sides are untouched, whichever file holds them now. */
function dropUntouched(before, now) {
  const earlier = [...before]
  const edited = now.filter(({ text }) => {
    const index = earlier.findIndex((fn) => fn.text === text)
    if (index !== -1) {
      earlier.splice(index, 1)
    }
    return index === -1
  })
  return { earlier, edited }
}

/** Gives each function its earlier length, by name; same-named (or unnamed) ones pair longest first. */
function pairByName(earlier, edited) {
  const longestFirst = (a, b) => b.lines - a.lines
  // A short unnamed function cannot be told apart, so it is no evidence of an earlier length.
  const unpaired = Map.groupBy(
    earlier.filter(({ name, lines }) => name || lines > CAP - ALLOWANCE).sort(longestFirst),
    ({ name }) => name
  )
  const paired = [...edited]
    .sort(longestFirst)
    .map((fn) => ({ ...fn, was: unpaired.get(fn.name)?.shift()?.lines ?? 0 }))
  return { paired, gone: [...unpaired.values()].flat() }
}

/** Lines that left long functions: moving them elsewhere is a split, rename or merge, not growth. */
function countLinesFreed(paired, gone) {
  return [...paired, ...gone.map(({ lines }) => ({ was: lines, lines: 0 }))]
    .filter(({ was, lines }) => was > CAP - ALLOWANCE && lines < was)
    .reduce((sum, { was, lines }) => sum + was - lines, 0)
}

/** Functions over the cap that grew by more than the allowance and by more than long functions lost. */
export function findGrownFunctions(before, now) {
  const { earlier, edited } = dropUntouched(before, now)
  const { paired, gone } = pairByName(earlier, edited)
  let freed = countLinesFreed(paired, gone)
  return paired.filter(({ was, lines }) => {
    const growth = lines - was
    if (lines <= CAP || growth <= ALLOWANCE) {
      return false
    }
    if (growth > freed + ALLOWANCE) {
      return true
    }
    freed -= growth
    return false
  })
}

/** Whether this file held exactly this function before, as after a revert. */
function isRestored(root, comparisonBase, { filename, text }) {
  const args = ['log', '-1', '--format=%h', `-S${text}`, comparisonBase, '--', filename]
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true })
  // A shallow clone, or a function too long for the command line, finds nothing.
  return result.status === 0 && result.stdout.trim() !== ''
}

function isRegularFile(file) {
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() ?? false
}

/** Lengths at the change's base come from linting a scratch copy of its base sources. */
export function scanFunctionGrowth({ root, comparisonBase, files, baseSources, runOxlintScan }) {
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
    files.filter((file) => !TEST_OR_GENERATED.test(file) && isRegularFile(path.join(root, file))),
    scan
  )
  if (!now.some(({ lines }) => lines > CAP)) {
    return []
  }
  const baseRoot = mkdtempSync(path.join(tmpdir(), 'orca-function-length-'))
  try {
    for (const { file, source } of baseSources) {
      mkdirSync(path.dirname(path.join(baseRoot, file)), { recursive: true })
      writeFileSync(path.join(baseRoot, file), source)
    }
    const before = readFunctions(
      baseRoot,
      baseSources.map(({ file }) => file),
      scan
    )
    return findGrownFunctions(before, now)
      .filter((fn) => !isRestored(root, comparisonBase, fn))
      .map(({ filename, line, name, lines, was }) => ({
        filename,
        code: 'function-length',
        message: `${name ? `\`${name}\`` : 'This unnamed function'} is ${lines} code lines, ${was ? `was ${was}` : 'new in this change'}. A function may grow to ${CAP}, or by ${ALLOWANCE} if already near or over that. Extract a hook, section component or helper. If it must stay whole, put \`${WAY_OUT}\` on the line above it.`,
        labels: [{ span: { line } }]
      }))
  } finally {
    rmSync(baseRoot, { recursive: true, force: true })
  }
}
