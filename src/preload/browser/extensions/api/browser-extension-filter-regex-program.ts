/**
 * Compiles a filter-regex AST to a Thompson NFA and runs it without backtracking, so matching is
 * linear in input length like Chromium's RE2 whatever the pattern.
 */

import type { CharTest } from './browser-extension-filter-regex-classes'
import type { FilterRegexAssertion, FilterRegexNode } from './browser-extension-filter-regex-ast'

export const MAX_PROGRAM_SIZE = 8192
const MAX_COMPILE_STEPS = MAX_PROGRAM_SIZE * 4
// Why: bounds one match to a few milliseconds even at the largest program and a very long URL.
export const MAX_MATCH_STEPS = 1_000_000

const OP_MATCH = 0
const OP_CHAR = 1
const OP_TEST = 2
const OP_SPLIT = 3
const OP_ASSERT = 4

const ASSERTIONS: FilterRegexAssertion[] = [
  'textStart',
  'textEnd',
  'lineStart',
  'lineEnd',
  'wordBoundary',
  'notWordBoundary'
]

/** Parallel arrays by instruction. `args`: code point, test cost, assertion or second branch. */
export type FilterRegexProgram = {
  ops: number[]
  args: number[]
  nexts: number[]
  tests: (CharTest | undefined)[]
  start: number
}

export const compileFilterRegex = (root: FilterRegexNode): FilterRegexProgram => {
  const program: FilterRegexProgram = { ops: [], args: [], nexts: [], tests: [], start: 0 }
  let compileSteps = 0
  const emit = (op: number, arg: number, next: number, test?: CharTest): number => {
    if (program.ops.length >= MAX_PROGRAM_SIZE) {
      throw new RangeError('Filter regex too large')
    }
    program.args.push(arg)
    program.nexts.push(next)
    program.tests.push(test)
    return program.ops.push(op) - 1
  }
  /** Emits `node` so that it continues at `next`; returns its entry instruction. */
  const compile = (node: FilterRegexNode, next: number): number => {
    if (++compileSteps > MAX_COMPILE_STEPS) {
      throw new RangeError('Filter regex too large')
    }
    switch (node.kind) {
      case 'empty':
        return next
      case 'literal':
        return emit(OP_CHAR, node.codePoint, next)
      case 'test':
        return emit(OP_TEST, node.cost ?? 1, next, node.test)
      case 'assert':
        return emit(OP_ASSERT, ASSERTIONS.indexOf(node.assertion), next)
      case 'concat':
        return node.nodes.reduceRight((entry, child) => compile(child, entry), next)
      case 'alternate':
        return node.nodes
          .map((child) => compile(child, next))
          .reduceRight((rest, entry) => emit(OP_SPLIT, rest, entry))
      case 'repeat': {
        let entry = next
        if (node.max === Infinity) {
          entry = emit(OP_SPLIT, next, next)
          program.nexts[entry] = compile(node.node, entry)
        } else {
          for (let optional = node.min; optional < node.max; optional++) {
            entry = emit(OP_SPLIT, next, compile(node.node, entry))
          }
        }
        for (let required = 0; required < node.min; required++) {
          const prev = entry
          entry = compile(node.node, entry)
          // An empty body emits no instructions; repeating it cannot change the program.
          if (entry === prev) {
            break
          }
        }
        return entry
      }
    }
  }
  const match = emit(OP_MATCH, 0, 0)
  program.start = compile(root, match)
  return program
}

type Scratch = { marks: Int32Array; stack: Int32Array; lists: [Int32Array, Int32Array] }
let scratch: Scratch | null = null
let generation = 0

const isWordAt = (input: string, index: number): boolean => {
  const code = input.charCodeAt(index)
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    code === 95 ||
    (code >= 97 && code <= 122)
  )
}

const assertionHolds = (assertion: number, input: string, at: number): boolean => {
  switch (assertion) {
    case 0:
      return at === 0
    case 1:
      return at === input.length
    case 2:
      return at === 0 || input.charCodeAt(at - 1) === 10
    case 3:
      return at === input.length || input.charCodeAt(at) === 10
    default:
      return (isWordAt(input, at - 1) !== isWordAt(input, at)) === (assertion === 4)
  }
}

/** Whether the program matches anywhere in `input` (RE2 PartialMatch). Over budget is no match. */
export const runFilterRegexProgram = (program: FilterRegexProgram, input: string): boolean => {
  const { ops, args, nexts, tests } = program
  // Why: shared across matches, which never nest, so a match allocates nothing.
  scratch ??= {
    marks: new Int32Array(MAX_PROGRAM_SIZE),
    stack: new Int32Array(MAX_PROGRAM_SIZE * 2 + 1),
    lists: [new Int32Array(MAX_PROGRAM_SIZE), new Int32Array(MAX_PROGRAM_SIZE)]
  }
  const { marks, stack, lists } = scratch
  let list = lists[0]
  let count = 0
  let steps = 0
  const nextGeneration = (): void => {
    if (generation === 0x7fffffff) {
      marks.fill(0)
      generation = 0
    }
    generation++
  }
  /** Follows splits and assertions from `entry` at input offset `at`; true on reaching a match. */
  const addThread = (entry: number, at: number): boolean => {
    let top = 0
    stack[top++] = entry
    while (top > 0) {
      const pc = stack[--top]
      if (marks[pc] === generation) {
        continue
      }
      marks[pc] = generation
      steps++
      const op = ops[pc]
      if (op === OP_MATCH) {
        return true
      }
      if (op === OP_SPLIT) {
        stack[top++] = args[pc]
        stack[top++] = nexts[pc]
      } else if (op !== OP_ASSERT) {
        list[count++] = pc
      } else if (assertionHolds(args[pc], input, at)) {
        stack[top++] = nexts[pc]
      }
    }
    return false
  }

  nextGeneration()
  for (let at = 0; ;) {
    // Unanchored: a match may begin at every offset.
    if (addThread(program.start, at)) {
      return true
    }
    const codePoint = input.codePointAt(at)
    if (codePoint === undefined || steps > MAX_MATCH_STEPS) {
      return false
    }
    at += codePoint > 0xffff ? 2 : 1
    const reading = list
    const readCount = count
    list = reading === lists[0] ? lists[1] : lists[0]
    count = 0
    nextGeneration()
    for (let index = 0; index < readCount; index++) {
      const pc = reading[index]
      steps += ops[pc] === OP_TEST ? args[pc] : 1
      const consumed = ops[pc] === OP_CHAR ? args[pc] === codePoint : tests[pc]?.(codePoint)
      if (consumed && addThread(nexts[pc], at)) {
        return true
      }
    }
  }
}
