#!/usr/bin/env node
// Stamps dist/build-info.json with the code the engine is built from; /connect reports it (Q-384).
// Without git (the Docker build), QUIBO_ENGINE_COMMIT and QUIBO_ENGINE_COMMIT_TIME supply it.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'

const packageDir = join(import.meta.dirname, '..')

async function git(...args) {
  try {
    const result = await runProcess({ program: 'git', args, cwd: packageDir, timeoutMs: 10_000 })
    return result.code === 0 ? result.stdout.trim() : ''
  } catch {
    return ''
  }
}

function rootVersion() {
  try {
    return JSON.parse(readFileSync(join(packageDir, '../../../package.json'), 'utf8')).version ?? ''
  } catch {
    return ''
  }
}

const commit = process.env.QUIBO_ENGINE_COMMIT || (await git('rev-parse', 'HEAD'))
const commitTime =
  process.env.QUIBO_ENGINE_COMMIT_TIME ||
  (commit ? await git('show', '-s', '--format=%cI', commit) : '')
const build = Object.fromEntries(
  Object.entries({
    version: rootVersion(),
    commit,
    commitTime,
    builtAt: new Date().toISOString()
  }).filter(([, value]) => value)
)
writeFileSync(join(packageDir, 'dist/build-info.json'), `${JSON.stringify(build, null, 2)}\n`)
console.log(`Engine build: ${build.version ?? '?'} ${build.commit?.slice(0, 12) ?? 'no commit'}`)
