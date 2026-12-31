import { createHash, hash } from 'node:crypto'
import { deserialize, serialize } from 'node:v8'
import zlib from 'node:zlib'
import ts from 'typescript-api'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
import { propertyName } from '../module-requests/static-module-specifiers.mjs'
import { describeSourceText } from './event-loop-source-text.mjs'
import { extractUseFacts } from './gated-call-use-collector.mjs'
import { extractDeclarationFacts } from './main-blocking-declarations.mjs'
import { collectSqliteCallSites } from './sqlite-call-use-collector.mjs'

const factsBySources = new WeakMap()
const cacheBySources = new WeakMap()
const MAX_FACT_BYTES = 4 * 1024 * 1024

/** Rebuild the graph before calling. Compare with today's baselines even on a hit. */
export async function countEventLoopSources(root, inputs, entry, collect) {
  if (
    process.env.CI ||
    process.env.ORCA_EVENT_LOOP_FACTS_CACHE === '0' ||
    !zlib.zstdCompressSync ||
    !zlib.zstdDecompressSync
  ) {
    return collect(inputs.read())
  }
  const cache = openCloneResultCache(root, {
    name: 'event-loop-counts',
    disableVariable: 'ORCA_EVENT_LOOP_FACTS_CACHE',
    signature: () => analysisSignature(entry, ['typescript-api']),
    maxEntries: 4
  })
  const digest = createHash('sha256')
  for (const fingerprint of inputs.fingerprints()) {
    digest.update(JSON.stringify(fingerprint))
  }
  const key = digest.digest('base64url')
  let counts = cachedFacts(cache.get(key))
  if (!counts) {
    const current = inputs.read()
    const facts = cacheEventLoopSourceFacts(root, current)
    counts = await collect(current)
    facts.save()
    storeFacts(cache, key, counts)
  }
  cache.save()
  return counts
}

function cacheEventLoopSourceFacts(root, sources) {
  const cache = openCloneResultCache(root, {
    name: 'event-loop-facts',
    disableVariable: 'ORCA_EVENT_LOOP_FACTS_CACHE',
    signature: () => analysisSignature(import.meta.filename, ['typescript-api']),
    maxEntries: 12_000,
    shardByBase64Prefix: true
  })
  cacheBySources.set(sources, cache)
  return cache
}

function cachedFacts(data) {
  if (data === undefined) {
    return null
  }
  try {
    return deserialize(
      zlib.zstdDecompressSync(Buffer.from(data, 'base64'), { maxOutputLength: MAX_FACT_BYTES })
    )
  } catch {
    return null
  }
}

function storeFacts(cache, key, facts) {
  try {
    // Alias setup is excluded by object identity, which JSON loses.
    const bytes = serialize(facts)
    if (bytes.length <= MAX_FACT_BYTES) {
      const compressed = zlib.zstdCompressSync(bytes, {
        params: { [zlib.constants.ZSTD_c_compressionLevel]: 1 }
      })
      cache.set(key, compressed.toString('base64'))
    }
  } catch {
    // A runtime without structured serialization can still run the analysis.
  }
}

function entryFor(sources, file) {
  let entries = factsBySources.get(sources)
  if (!entries) {
    entries = new Map()
    factsBySources.set(sources, entries)
  }
  let entry = entries.get(file)
  if (!entry) {
    entry = { text: describeSourceText(file, sources.get(file)), parsed: null }
    entries.set(file, entry)
  }
  return entry
}

/** Cheap text facts used to skip files that cannot match; see describeSourceText. */
export function eventLoopSourceText(sources, file) {
  return entryFor(sources, file).text
}

function extractIpcFacts(source) {
  let sendSyncCalls = 0
  let returnValueWrites = 0
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      (ts.isPropertyAccessExpression(node.expression) ||
        ts.isElementAccessExpression(node.expression)) &&
      propertyName(node.expression) === 'sendSync'
    ) {
      sendSyncCalls++
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      (ts.isPropertyAccessExpression(node.left) || ts.isElementAccessExpression(node.left)) &&
      propertyName(node.left) === 'returnValue'
    ) {
      returnValueWrites++
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { sendSyncCalls, returnValueWrites }
}

/**
 * Parses a file once and keeps only what the main-blocking ratchets count. The AST is dropped on return:
 * keeping one per file costs gigabytes.
 */
export function eventLoopSourceFacts(sources, file) {
  const entry = entryFor(sources, file)
  if (!entry.parsed) {
    const contents = sources.get(file)
    const cache = cacheBySources.get(sources)
    const key = cache && hash('sha256', `${file}\0${contents}`, 'base64url')
    if (cache) {
      entry.parsed = cachedFacts(cache.get(key))
      if (entry.parsed) {
        return entry.parsed
      }
    }
    const source = ts.createSourceFile(
      file,
      contents,
      { languageVersion: ts.ScriptTarget.Latest, jsDocParsingMode: ts.JSDocParsingMode.ParseNone },
      true
    )
    if (source.parseDiagnostics.length > 0) {
      throw new Error(`Cannot parse ${file}; the main-blocking ratchets must not skip it.`)
    }
    const uses = extractUseFacts(source)
    entry.parsed = {
      uses,
      declarations: extractDeclarationFacts(file, source, uses.identifiers),
      sqliteCallSites: entry.text.mayCallSqlite
        ? collectSqliteCallSites(file, contents, source)
        : [],
      ipc: /sendSync|returnValue/.test(entry.text.text)
        ? extractIpcFacts(source)
        : { sendSyncCalls: 0, returnValueWrites: 0 }
    }
    if (cache) {
      storeFacts(cache, key, entry.parsed)
    }
  }
  return entry.parsed
}
