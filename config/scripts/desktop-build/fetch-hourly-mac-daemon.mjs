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
const REQUEST_TRIES = 3
const RETRY_DELAY_MS = 3_000
// Ends before the step's own limit, which would cut the warning off.
const deadlineAt = Date.now() + 80_000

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

/** Repeats a lost connection or a server error; any other answer is final. */
async function request(path, read) {
  for (let attempt = 1; ; attempt++) {
    let failure
    try {
      const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/actions/${path}`, {
        headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json' },
        signal: AbortSignal.timeout(Math.max(1, Math.min(30_000, deadlineAt - Date.now())))
      })
      if (response.ok) {
        return await read(response)
      }
      failure = `GitHub answered ${response.status} for ${path.split('?')[0]}`
      if (response.status < 500) {
        attempt = REQUEST_TRIES
      }
    } catch (error) {
      failure = [error.message, error.cause?.code].filter(Boolean).join(' ')
    }
    if (attempt >= REQUEST_TRIES || Date.now() + RETRY_DELAY_MS >= deadlineAt) {
      throw new Error(failure)
    }
    console.log(`Trying again in ${RETRY_DELAY_MS / 1000}s: ${failure}`)
    await delay(RETRY_DELAY_MS)
  }
}

const readJson = (response) => response.json()

/** GitHub starts that workflow from main only; its title names the hourly run that started it. */
async function findArtifact() {
  const { workflow_runs: runs } = await request(
    `workflows/${WORKFLOW}/runs?event=workflow_run&branch=main&per_page=30`,
    readJson
  )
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
  const { artifacts } = await request(
    `runs/${matching[0].id}/artifacts?name=${name}&per_page=10`,
    readJson
  )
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
  const packed = Buffer.from(
    await request(`artifacts/${artifact.id}/zip`, (response) => response.arrayBuffer())
  )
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
  // After a failed connection the process has stayed alive for another 20 s.
  process.exit(1)
})
