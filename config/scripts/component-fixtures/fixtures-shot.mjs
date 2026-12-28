#!/usr/bin/env node
// Usage: pnpm fixtures:shot <id|glob>... [--once] [--theme dark|light|both] [--scale 2] [--out dir]
//        pnpm fixtures:shot --list | --stop
import path from 'node:path'
import { parseArgs } from 'node:util'
import {
  callFixtureServer,
  ensureFixtureServer,
  stopFixtureServer
} from './fixture-server-client.mjs'
import { matchFixtureIds } from './fixture-paths.mjs'
import { listSourceFixtures } from './fixture-source-list.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    theme: { type: 'string', default: 'dark' },
    scale: { type: 'string', default: '1' },
    out: { type: 'string' },
    once: { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
    stop: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false }
  }
})

async function main() {
  if (values.stop) {
    console.log(
      (await stopFixtureServer()) ? 'Fixture server stopped.' : 'No shared fixture server running.'
    )
    return
  }
  if (!values.list && positionals.length === 0) {
    console.error(
      'Usage: pnpm fixtures:shot <id|glob>... [--once] [--theme dark|light|both] | --list | --stop'
    )
    process.exitCode = 2
    return
  }
  if (values.list) {
    for (const fixture of listSourceFixtures()) {
      console.log(values.json ? JSON.stringify(fixture) : `${fixture.id}\t${fixture.file}`)
    }
    return
  }
  const knownIds = listSourceFixtures().map((entry) => entry.id)
  if (!positionals.some((pattern) => matchFixtureIds(knownIds, pattern).length > 0)) {
    console.error(`No fixture matches ${positionals.join(', ')}. Use --list to find ids.`)
    process.exitCode = 1
    return
  }
  const startedAt = performance.now()
  const request = {
    ids: positionals,
    theme: values.theme,
    scale: Number(values.scale),
    outDir: values.out ? path.resolve(values.out) : undefined
  }
  const server = await ensureFixtureServer({
    onStart: () => console.error('[fixtures] starting server (first run takes a few seconds)…'),
    singleBatch: values.once ? request : undefined
  })
  const payload = server.payload ?? (await callFixtureServer(server.url, 'shot', request))
  if (
    payload.error ||
    payload.results?.some((result) => result.error || result.pageErrors?.length)
  ) {
    process.exitCode = 1
  }
  if (values.json) {
    console.log(JSON.stringify({ ...payload, totalMs: Math.round(performance.now() - startedAt) }))
    return
  }
  if (payload.error) {
    console.error(payload.error)
    process.exitCode = 1
    return
  }
  for (const result of payload.results) {
    if (result.error) {
      console.error(`FAIL ${result.id} [${result.theme}]: ${result.error}`)
      process.exitCode = 1
    } else {
      console.log(path.relative(process.cwd(), result.path))
    }
    for (const pageError of result.pageErrors ?? []) {
      console.error(`  page error (${result.id}): ${pageError.split('\n')[0]}`)
    }
  }
  const totalMs = Math.round(performance.now() - startedAt)
  console.error(
    `[fixtures] ${payload.results.length} shot(s) in ${totalMs}ms${server.started ? ' (cold start)' : ''}`
  )
}

main().catch((error) => {
  console.error(error?.message ?? error)
  process.exitCode = 1
})
