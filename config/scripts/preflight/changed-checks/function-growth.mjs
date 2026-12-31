import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { isRegularFile } from '../../git/pr-diff-base/changed-sources.mjs'
import { getTypeScript } from '../../tool-invocation/typescript-api.mjs'
import { isGrowthExempt } from './growth-rule-scope.mjs'

const CONFIG_PATH = 'config/oxlint-function-growth.json'
// `allowance` is room for a small fix, counted from the function's own size so none sits one step from failing.
const RULES = [
  {
    code: 'function-length',
    oxlintRule: 'max-lines-per-function',
    measure: (message) => Number(/too many lines \((\d+)\)/.exec(message)[1]),
    cap: 200,
    allowance: 25,
    describe: (size) => `is ${size} code lines`,
    advice:
      'A function may grow to 200, or by 25 if already near or over that. Extract a hook, section component or helper.'
  },
  {
    code: 'function-complexity',
    oxlintRule: 'complexity',
    // Complexity counts each function as 1 before its branches, so a split would look like growth.
    measure: (message) => Number(/complexity of (\d+)/.exec(message)[1]) - 1,
    cap: 40,
    allowance: 5,
    describe: (size) => `has ${size} branches`,
    advice:
      'A function may reach 40 branches (each `if`, loop, `case`, `catch`, `?:`, `&&`, `||`, `??`, `?.` and default value is one), or gain 5 if already near or over that. Extract a helper, or use a lookup table.'
  },
  {
    code: 'function-parameters',
    // Reports only functions over the cap, and spans the parameter list instead of the function.
    oxlintRule: 'max-params',
    measure: (message) => Number(/too many parameters \((\d+)\)/.exec(message)[1]),
    cap: 7,
    enforcedFrom: '2026-12-31T00:00:00Z',
    findGrown: findAddedParameters,
    describe: (size) => `has ${size} parameters`,
    advice:
      'A function may have 7, or as many as it had if that was more. Pass one object with named fields instead.'
  }
]
// Batches fit Windows' 32,767-character command line and bound the output: max 0 reports every function.
const FILES_PER_SCAN = 200

/** Name of a function oxlint left unnamed: `const Name: Type = memo(`, `name = ` or `name: ` before it. */
function assignedName(precedingSource) {
  // A parameter list also has `async` or type parameters before it.
  let preceding = precedingSource.replace(/(?:\basync\s*)?(?:<[^()]*>\s*)?$/, '').trimEnd()
  const wrapperCall = /[\w$.]+(?:<[^()]*>)?\($/
  while (wrapperCall.test(preceding)) {
    preceding = preceding.replace(wrapperCall, '').trimEnd()
  }
  const match =
    /.*\b(?:const|let|var)\s+([\w$]+)[^=]*=$/s.exec(preceding) ?? /([\w$]+)\s*[=:]$/.exec(preceding)
  return match?.[1] ?? null
}

/** Every function of `files` once per rule, with its `size` under that rule. */
function readFunctions(directory, files, scan) {
  const functions = []
  for (let start = 0; start < files.length; start += FILES_PER_SCAN) {
    const sources = new Map()
    for (const { filename, code, labels, message } of scan(
      files.slice(start, start + FILES_PER_SCAN),
      directory
    )) {
      const rule = RULES.find(({ oxlintRule }) => code === `eslint(${oxlintRule})`)
      if (!rule) {
        continue // A parse error, which the other scans report.
      }
      if (!sources.has(filename)) {
        sources.set(filename, readFileSync(path.resolve(directory, filename)))
      }
      const source = sources.get(filename)
      const { offset, length, line } = labels[0].span
      const preceding = source.toString('utf8', Math.max(0, offset - 200), offset)
      functions.push({
        rule,
        filename,
        line,
        name: /[`']([^`']+)[`']/.exec(message)?.[1] ?? assignedName(preceding),
        size: rule.measure(message),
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

/** Gives each function its earlier size, by name; same-named (or unnamed) ones pair largest first. */
function pairByName(earlier, edited, nearCap) {
  const largestFirst = (a, b) => b.size - a.size
  // A small unnamed function cannot be told apart, so it is no evidence of an earlier size.
  const unpaired = Map.groupBy(
    earlier.filter(({ name, size }) => name || size > nearCap).sort(largestFirst),
    ({ name }) => name
  )
  const paired = [...edited]
    .sort(largestFirst)
    .map((fn) => ({ ...fn, was: unpaired.get(fn.name)?.shift()?.size ?? 0 }))
  return { paired, gone: [...unpaired.values()].flat() }
}

/** Whether `fn` calls, renders or passes on the function called `name`. */
function uses(fn, name) {
  const ts = getTypeScript()
  const isUse = (node) =>
    (ts.isIdentifier(node) && node.text === name) ||
    (ts.isPrivateIdentifier(node) && node.text === `#${name}`) ||
    ts.forEachChild(node, isUse) === true
  return isUse(ts.createSourceFile(fn.filename, fn.text, ts.ScriptTarget.Latest, false))
}

/** A small wrapper may keep the name of a function whose body moved to one it uses: compare that body. */
function followMovedBodies(paired, cap) {
  for (const wrapper of paired.filter(({ was, size }) => was > cap && size <= cap)) {
    const body = paired.find(
      ({ was, size, name }) => was === 0 && size > cap && size <= wrapper.was && uses(wrapper, name)
    )
    if (body) {
      body.was = wrapper.was
      wrapper.was = 0
    }
  }
}

/** Lenient: any earlier function of that name with as many parameters, or with the same list, will do. */
function findAddedParameters(before, now) {
  const list = ({ text }) => text.replaceAll(/\s|,(?=\s*\)$)/g, '')
  const lists = new Set(before.map(list))
  return now
    .map((fn) => ({
      ...fn,
      was: Math.max(0, ...before.filter(({ name }) => name === fn.name).map(({ size }) => size))
    }))
    .filter((fn) => fn.size > fn.was && !lists.has(list(fn)))
}

/** Functions over the cap that grew by more than the allowance and by more than large functions lost. */
function findGrownFunctions(before, now, { cap, allowance }) {
  const nearCap = cap - allowance
  const { earlier, edited } = dropUntouched(before, now)
  const { paired, gone } = pairByName(earlier, edited, nearCap)
  followMovedBodies(paired, cap)
  const shrunk = paired.filter(({ was, size }) => was > nearCap && size < was)
  // Size that left large functions: moving it elsewhere is a split, rename or merge, not growth.
  let freed =
    shrunk.reduce((sum, { was, size }) => sum + was - size, 0) +
    gone.filter(({ size }) => size > nearCap).reduce((sum, { size }) => sum + size, 0)
  return paired.filter(({ was, size }) => {
    const growth = size - was
    if (size <= cap || growth <= allowance) {
      return false
    }
    if (growth > freed + allowance) {
      return true
    }
    freed -= growth
    return false
  })
}

function describeGrowth({ rule, filename, line, name, size, was, text }) {
  const wayOut = `// oxlint-disable-next-line ${rule.oxlintRule} -- <reason>`
  return {
    filename,
    code: rule.code,
    message: `${name ? `\`${name}\`` : 'This function'} ${rule.describe(size)}, ${was ? `was ${was}` : 'new or renamed in this change'}. ${rule.advice} If it must stay whole, put \`${wayOut}\` on the line above it.`,
    labels: [{ span: { line } }],
    enforcedFrom: rule.enforcedFrom,
    restores: [{ file: filename, text }]
  }
}

/** Sizes at the change's base come from linting a scratch copy of its base sources. */
export function scanFunctionGrowth({ root, files, baseSources, runOxlintScan }) {
  const scan = (paths, directory) =>
    runOxlintScan(
      root,
      {
        label: 'function growth',
        args: ['--config', path.join(root, CONFIG_PATH), '--disable-nested-config']
      },
      paths,
      directory
    )
  const now = readFunctions(
    root,
    files.filter((file) => !isGrowthExempt(file) && isRegularFile(path.join(root, file))),
    scan
  )
  if (!now.some(({ rule, size }) => size > rule.cap)) {
    return []
  }
  const baseRoot = mkdtempSync(path.join(tmpdir(), 'orca-function-growth-'))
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
    return RULES.flatMap((rule) => {
      const ofRule = (functions) => functions.filter((fn) => fn.rule === rule)
      const findGrown = rule.findGrown ?? findGrownFunctions
      return findGrown(ofRule(before), ofRule(now), rule).map(describeGrowth)
    })
  } finally {
    rmSync(baseRoot, { recursive: true, force: true })
  }
}
