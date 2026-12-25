import { Buffer } from 'node:buffer'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { transformSync } from 'oxc-transform-react'
import {
  findMemoizedCalls,
  findPlainFunctionCalls,
  findSourceHazards,
  findVirtualizerMemoFlows,
  hookCallLines,
  isReactName,
  renderLiveReadLines,
  renderStoreReadLines
} from './react-compiler-hazards.mjs'

// Everything here is cached by file content: a result may depend only on its arguments, never on
// other files. Cross-file rules belong in the ratchet, which combines these facts on every run.

const COMPILER_OPTIONS = {
  jsx: 'preserve',
  reactCompiler: { target: '19', reportDiagnostics: true },
  sourcemap: false
}
const PLAIN_NAMES = { has: (name) => !isReactName(name) }

// Diagnostic spans are UTF-8 byte offsets.
function lineAt(bytes, offset) {
  let line = 1
  for (
    let index = bytes.indexOf(10);
    index !== -1 && index < offset;
    index = bytes.indexOf(10, index + 1)
  ) {
    line += 1
  }
  return line
}

function sourceLineOf(text, snippet) {
  const index = text.split('\n').findIndex((line) => line.includes(snippet.split('(')[0]))
  return index === -1 ? '?' : index + 1
}

/**
 * One file's compiler result: `hazards` are `[fn:kind, detail]`, `memoizedReads` the plain calls
 * inside memo blocks as `[fn, callee, renderLines]`, `functionCalls` who calls what.
 */
export function collectFileFacts(rel, text, virtualizerHooks) {
  const functionCalls = findPlainFunctionCalls(rel, text)
  const output = transformSync(rel, text, COMPILER_OPTIONS)
  if (output.fatal) {
    const message = output.errors[0]?.message ?? 'fatal'
    return {
      compiled: 0,
      diagnostics: [{ line: 0, message }],
      hazards: [],
      memoizedReads: [],
      functionCalls
    }
  }
  const bytes = Buffer.from(text)
  const diagnostics = output.errors.map((error) => ({
    line: lineAt(bytes, error.labels[0]?.start ?? 0),
    message: error.message.split('\n')[0]
  }))
  const hazards = []
  for (const flow of findVirtualizerMemoFlows(rel, text, output.code, virtualizerHooks)) {
    hazards.push([
      `${flow.fn}:virtualizer-in-memo-block`,
      `${sourceLineOf(text, flow.text)}: ${flow.text}`
    ])
  }
  for (const hazard of findSourceHazards(rel, text)) {
    hazards.push([`${hazard.fn}:${hazard.kind}`, `${hazard.line}: ${hazard.text}`])
  }
  const memoizedReads = []
  const storeReadFns = new Set()
  for (const { fn, kind, name } of findMemoizedCalls(rel, output.code, PLAIN_NAMES)) {
    if (kind === 'store-read') {
      storeReadFns.add(fn)
    } else if (kind === 'live-read') {
      // A call inside the source's own useMemo or a closure keeps its written behavior.
      const lines = renderLiveReadLines(rel, text, fn, name)
      if (lines.length > 0) {
        memoizedReads.push([fn, name, lines])
      }
    } else {
      const lines = hookCallLines(rel, text, fn, name)
      hazards.push([`${fn}:hook-in-memo-block`, `${lines.join(', ')}: ${name}()`])
    }
  }
  for (const fn of storeReadFns) {
    // A read inside the source's own useMemo keeps its written deps, so only render-level ones count.
    for (const line of renderStoreReadLines(rel, text, fn)) {
      hazards.push([`${fn}:store-read-in-memo-block`, `${line}: getState()`])
    }
  }
  return {
    compiled: output.code.match(/= _c\d*\(\d+\)/g)?.length ?? 0,
    diagnostics,
    hazards,
    memoizedReads,
    functionCalls
  }
}

if (!isMainThread && workerData?.reactCompilerFacts) {
  parentPort.postMessage(
    workerData.reactCompilerFacts.map(({ rel, text, hooks }) => collectFileFacts(rel, text, hooks))
  )
}
