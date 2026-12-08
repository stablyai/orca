#!/usr/bin/env node
// Decodes a V8 .cpuprofile using hidden source maps (out/main/**/*.js.map) and prints top self/total hotspots.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { TraceMap, originalPositionFor } = require('@jridgewell/trace-mapping')

const mapCache = new Map()

function loadMapForFile(filePath) {
  if (mapCache.has(filePath)) {
    return mapCache.get(filePath)
  }
  const mapPath = `${filePath}.map`
  if (!fs.existsSync(mapPath)) {
    mapCache.set(filePath, null)
    return null
  }
  try {
    const map = new TraceMap(JSON.parse(fs.readFileSync(mapPath, 'utf8')))
    mapCache.set(filePath, map)
    return map
  } catch {
    mapCache.set(filePath, null)
    return null
  }
}

export function decodeCpuProfile(profile, { topN = 25, dropIdle = true } = {}) {
  const nodeById = new Map()
  const parentById = new Map()
  for (const node of profile.nodes ?? []) {
    nodeById.set(node.id, node)
    for (const childId of node.children ?? []) {
      parentById.set(childId, node.id)
    }
  }
  const samples = profile.samples ?? []
  const deltas = profile.timeDeltas ?? []
  const labelCache = new Map()

  const resolveLabel = (node) => {
    const cached = labelCache.get(node.id)
    if (cached) {
      return cached
    }
    const cf = node.callFrame ?? {}
    let fn = cf.functionName || '(anonymous)'
    let url = cf.url || ''
    let line = (cf.lineNumber ?? 0) + 1
    let col = (cf.columnNumber ?? 0) + 1
    if (url.startsWith('file://')) {
      url = decodeURIComponent(url.slice('file://'.length))
    }
    if (url && fs.existsSync(`${url}.map`)) {
      const map = loadMapForFile(url)
      if (map) {
        const orig = originalPositionFor(map, { line, column: Math.max(0, col - 1) })
        if (orig?.source) {
          url = orig.source.replace(/^(\.\.\/)+/, '')
          line = orig.line ?? line
          if (orig.name) {
            fn = orig.name
          }
        }
      }
    } else if (url) {
      url = path.basename(url)
    }
    const label = url ? `${fn} (${url}:${line})` : fn
    labelCache.set(node.id, label)
    return label
  }

  const selfUs = new Map()
  const totalUs = new Map()
  let totalAllUs = 0
  let idleAllUs = 0
  let gcAllUs = 0

  // Skip timeDeltas[0] (Profiler.start lead-in before samples[0]); attribute deltas[i] to samples[i - 1].
  for (let i = 1; i < samples.length; i += 1) {
    const dt = Math.max(0, deltas[i] ?? 0)
    totalAllUs += dt
    const leaf = nodeById.get(samples[i - 1])
    if (!leaf) {
      continue
    }
    const leafName = leaf.callFrame?.functionName ?? ''
    if (leafName === '(idle)') {
      idleAllUs += dt
      if (dropIdle) {
        continue
      }
    }
    if (leafName === '(garbage collector)') {
      gcAllUs += dt
    }
    const leafLabel = resolveLabel(leaf)
    selfUs.set(leafLabel, (selfUs.get(leafLabel) ?? 0) + dt)

    const seen = new Set()
    let cur = leaf
    while (cur) {
      const n = cur.callFrame?.functionName ?? ''
      if (n !== '(root)' && n !== '(idle)') {
        const lbl = resolveLabel(cur)
        if (!seen.has(lbl)) {
          seen.add(lbl)
          totalUs.set(lbl, (totalUs.get(lbl) ?? 0) + dt)
        }
      }
      const pid = parentById.get(cur.id)
      cur = pid !== undefined ? nodeById.get(pid) : undefined
    }
  }

  const activeAllUs = Math.max(0, totalAllUs - idleAllUs)
  const rank = (m) =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([fn, us]) => ({
        fn,
        ms: Math.round((us / 1_000) * 10) / 10,
        pctActive: activeAllUs > 0 ? Math.round((us / activeAllUs) * 1000) / 10 : 0
      }))

  return {
    totalMs: Math.round(totalAllUs / 1_000),
    activeMs: Math.round(activeAllUs / 1_000),
    gcMs: Math.round(gcAllUs / 1_000),
    busyPct: totalAllUs > 0 ? Math.round((activeAllUs / totalAllUs) * 1000) / 10 : 0,
    topSelf: rank(selfUs),
    topTotal: rank(totalUs)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const file = process.argv[2]
  if (!file) {
    console.error('Usage: decode-cpuprofile.mjs <file.cpuprofile> [topN]')
    process.exit(1)
  }
  const topN = Number(process.argv[3] ?? 25)
  const prof = JSON.parse(fs.readFileSync(file, 'utf8'))
  const out = decodeCpuProfile(prof, { topN })
  console.log(`Total=${out.totalMs}ms Active=${out.activeMs}ms (${out.busyPct}%) GC=${out.gcMs}ms`)
  console.log('\nTop Self:')
  for (const r of out.topSelf) {
    console.log(`  ${String(r.ms).padStart(8)}ms (${String(r.pctActive).padStart(5)}%)  ${r.fn}`)
  }
  console.log('\nTop Total:')
  for (const r of out.topTotal) {
    console.log(`  ${String(r.ms).padStart(8)}ms (${String(r.pctActive).padStart(5)}%)  ${r.fn}`)
  }
}
