#!/usr/bin/env node
// Finds the daemon compiled for this exact hourly run and checks it before the app job signs it.
// Any doubt fails this step, and the hourly goes on with the app alone.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import hourlyMacDaemon from '../macos/terminal-host-bundle/hourly-mac-daemon-notarization.cjs'
import { verifyNativeBinaryFormat } from '../native-build/native-binary-format.mjs'

const WORKFLOW = 'publish-hourly-mac-daemon-jit-runtime.yml'
const RUNTIME = 'orca-daemon-runtime'
const POLL_MS = 10_000
const WAIT_MS = 45_000

const {
  GH_TOKEN,
  GITHUB_API_URL = 'https://api.github.com',
  GITHUB_REPOSITORY,
  GITHUB_RUN_ID,
  GITHUB_OUTPUT,
  SOURCE_SHA,
  APP_VERSION,
  OUT_DIR
} = process.env
const arch = process.env.MAC_ARCH
const outDir = resolve(OUT_DIR)
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function request(path) {
  const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/${path}`, {
    headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(30_000)
  })
  if (!response.ok) {
    throw new Error(`GitHub answered ${response.status} for ${path.split('?')[0]}`)
  }
  return response
}

/** GitHub starts that workflow from main only; its title names the hourly run that started it. */
async function findArtifact() {
  const { workflow_runs: runs } = await (
    await request(`workflows/${WORKFLOW}/runs?event=workflow_run&branch=main&per_page=30`)
  ).json()
  const matching = runs.filter(
    (run) => run.display_title === `Mac daemon for hourly ${GITHUB_RUN_ID}`
  )
  if (matching.length > 1) {
    throw new Error(`${matching.length} runs claim this hourly`)
  }
  if (matching.length === 0) {
    return null
  }
  const name = `hourly-mac-daemon-compiled-${arch}`
  const { artifacts } = await (
    await request(`runs/${matching[0].id}/artifacts?name=${name}&per_page=10`)
  ).json()
  if (artifacts.length > 1) {
    throw new Error(`Run ${matching[0].id} has ${artifacts.length} files named ${name}`)
  }
  return artifacts[0] ?? null
}

async function waitForArtifact() {
  const deadline = Date.now() + WAIT_MS
  for (;;) {
    const artifact = await findArtifact()
    if (artifact) {
      return artifact
    }
    if (Date.now() + POLL_MS > deadline) {
      throw new Error('The daemon for this hourly is not ready')
    }
    await delay(POLL_MS)
  }
}

async function main() {
  const artifact = await waitForArtifact()
  const packed = Buffer.from(await (await request(`artifacts/${artifact.id}/zip`)).arrayBuffer())
  if (artifact.digest !== `sha256:${sha256(packed)}`) {
    throw new Error('The download does not match the digest GitHub recorded at upload')
  }
  mkdirSync(outDir, { recursive: true })
  const archive = join(outDir, 'compiled.zip')
  writeFileSync(archive, packed)
  const files = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n')
  if (files.sort().join() !== `manifest.json,${RUNTIME}`) {
    throw new Error(`Unexpected files: ${files.join()}`)
  }
  execFileSync('unzip', ['-q', '-o', archive, '-d', outDir])
  const runtime = join(outDir, RUNTIME)
  const manifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8'))
  const expected = {
    version: APP_VERSION,
    commit: SOURCE_SHA,
    arch,
    sha256: sha256(readFileSync(runtime))
  }
  for (const [key, value] of Object.entries(expected)) {
    if (!value || manifest[key] !== value) {
      throw new Error(`The daemon's ${key} is ${manifest[key]}, expected ${value}`)
    }
  }
  verifyNativeBinaryFormat(runtime, 'darwin', arch)
  appendFileSync(GITHUB_OUTPUT, `runtime=${runtime}\n`)
  console.log(`Signing the daemon of artifact ${artifact.id}: ${JSON.stringify(expected)}`)
}

await main().catch((error) => {
  hourlyMacDaemon.warnNoHourlyMacDaemon(arch, error.message)
  process.exitCode = 1
})
