import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Stands in for npm: a dry-run install writes `dryRunLog` where npm would; the rest prints npm 11's answers.
const npm = vi.hoisted(() => ({ dryRunLog: '', root: '' }))
vi.mock('@orca/process-host', () => ({
  runProcess: async (spec: { args: string[]; env: Record<string, string> }) => {
    if (spec.args[0] === 'install') {
      const { mkdir, writeFile } = await import('node:fs/promises')
      await mkdir(spec.env.npm_config_logs_dir, { recursive: true })
      await writeFile(
        `${spec.env.npm_config_logs_dir}/2026-12-16T14_10_18_813Z-debug-0.log`,
        npm.dryRunLog
      )
      return { code: 1, stdout: '', stderr: '', timedOut: false }
    }
    if (spec.args[0] === 'root') {
      return { code: 0, stdout: `${npm.root}\n`, stderr: '', timedOut: false }
    }
    const stdout = spec.args.at(-1) === 'min-release-age' ? '30\n' : 'null\n'
    return { code: 0, stdout, stderr: '', timedOut: false }
  }
}))

import { npmFailureReason } from './agent-cli-npm-failure'

// Debug logs as npm wrote them, without their silly and http lines.
const NPM_11_REGISTRY_DOWN = `0 verbose cli /usr/bin/node /usr/lib/node_modules/npm/bin/npm-cli.js
1 info using npm@11.21.3
7 verbose title npm install opencode-ai@1.19.6
8 verbose argv "install" "--global" "opencode-ai@1.19.6"
19 error code ECONNREFUSED
20 error syscall connect
21 error errno ECONNREFUSED
22 error FetchError: request to http://127.0.0.1:9/opencode-ai failed, reason: connect ECONNREFUSED 127.0.0.1:9
22 error     at ClientRequest.<anonymous> (/usr/lib/node_modules/npm/node_modules/minipass-fetch/lib/index.js:130:14)
22 error     at process.processTicksAndRejections (node:internal/process/task_queues:91:21) {
22 error   code: 'ECONNREFUSED',
22 error   requiredBy: '.'
22 error }
23 error
23 error If you are behind a proxy, please make sure that the 'proxy' config is set properly.  See: 'npm help config'
29 verbose exit 1
30 verbose code 1
32 error A complete log of this run can be found in: /logs/2026-12-16T13_30_08_336Z-debug-0.log
`
const NPM_8_NO_SUCH_VERSION = `1 info using npm@8.19.4
21 verbose title npm install @moonshot-ai/kimi-code@2.10.1
22 verbose argv "install" "--global" "@moonshot-ai/kimi-code@2.10.1"
47 verbose stack     at module.exports (/usr/lib/node_modules/npm/node_modules/npm-pick-manifest/lib/index.js:209:23)
52 error code ETARGET
53 error notarget No matching version found for @moonshot-ai/kimi-code@2.10.1.
54 error notarget In most cases you or one of your dependencies are requesting
54 error notarget a package version that doesn't exist.
55 verbose exit 1
60 error A complete log of this run can be found in:
60 error     /logs/2026-12-16T13_32_05_975Z-debug-0.log
`
const NPM_LS_TREE_PROBLEMS = `7 verbose title npm list
8 verbose argv "list" "--global" "--depth" "0"
12 error code ELSPROBLEMS
13 error extraneous: left-pad@1.3.0 /usr/lib/node_modules/left-pad
16 verbose exit 1
`
const NPM_VIEW_OK = `7 verbose title npm view opencode-ai version
8 verbose argv "view" "opencode-ai" "version"
12 http fetch GET 200 https://registry.npmjs.org/opencode-ai 81ms (cache revalidated)
17 verbose exit 0
18 info ok
`
const NPM_VIEW_FAILED = `7 verbose title npm view opencode-ai version
8 verbose argv "view" "opencode-ai" "version"
12 error code ECONNRESET
17 verbose exit 1
`
const NPM_11_TOO_NEW = `6 verbose title npm install @openai/codex@0.178.0
7 verbose argv "install" "--global" "--dry-run" "--no-audit" "--no-fund" "@openai/codex@0.178.0"
20 error code ETARGET
21 error notarget No matching version found for @openai/codex@0.178.0 with a date before 11/16/2026, 6:10:18 AM.
22 error notarget In most cases you or one of your dependencies are requesting a package version that doesn't exist.
29 verbose exit 1
`

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agent-cli-npm-failure-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

// No installed version is passed, so nothing here asks npm anything.
const reasonFor = (output: string): Promise<string> =>
  npmFailureReason({
    agent: 'opencode',
    npm: { dir, env: {} },
    realPath: '/usr/lib/node_modules/opencode-ai/bin/opencode',
    output,
    installed: null,
    latest: '1.19.6',
    endedOnItsOwn: true
  })

describe('npmFailureReason', () => {
  it("recovers each failed npm command's errors from the update's logs, without a thrown error's stack frames", async () => {
    await writeFile(join(dir, '2026-12-16T13_30_07_100Z-debug-0.log'), NPM_LS_TREE_PROBLEMS)
    // A command that failed and then worked did not stop the update.
    await writeFile(join(dir, '2026-12-16T13_30_07_500Z-debug-0.log'), NPM_VIEW_FAILED)
    await writeFile(join(dir, '2026-12-16T13_30_07_900Z-debug-0.log'), NPM_VIEW_OK)
    // The updater retried the install; the last attempt is the one shown.
    await writeFile(
      join(dir, '2026-12-16T13_30_08_000Z-debug-0.log'),
      NPM_11_REGISTRY_DOWN.replace('ECONNREFUSED 127.0.0.1:9\n', 'ECONNRESET\n')
    )
    await writeFile(join(dir, '2026-12-16T13_30_08_336Z-debug-0.log'), NPM_11_REGISTRY_DOWN)
    await writeFile(join(dir, '2026-12-16T13_32_05_975Z-debug-0.log'), NPM_8_NO_SUCH_VERSION)

    expect(await reasonFor('Upgrade failed for npm (exit code 1).')).toBe(
      [
        'npm install --global opencode-ai@1.19.6',
        'npm error code ECONNREFUSED',
        'npm error syscall connect',
        'npm error errno ECONNREFUSED',
        'npm error FetchError: request to http://127.0.0.1:9/opencode-ai failed, reason: connect ECONNREFUSED 127.0.0.1:9',
        "npm error   code: 'ECONNREFUSED',",
        "npm error   requiredBy: '.'",
        'npm error }',
        'npm error',
        "npm error If you are behind a proxy, please make sure that the 'proxy' config is set properly.  See: 'npm help config'",
        'npm error A complete log of this run can be found in: /logs/2026-12-16T13_30_08_336Z-debug-0.log',
        'npm install --global @moonshot-ai/kimi-code@2.10.1',
        'npm error code ETARGET',
        'npm error notarget No matching version found for @moonshot-ai/kimi-code@2.10.1.',
        'npm error notarget In most cases you or one of your dependencies are requesting',
        "npm error notarget a package version that doesn't exist.",
        'npm error A complete log of this run can be found in:',
        'npm error     /logs/2026-12-16T13_32_05_975Z-debug-0.log'
      ].join('\n')
    )
  })

  it('adds nothing when the updater already printed what npm reported, or npm reported no error', async () => {
    await writeFile(join(dir, '2026-12-16T13_30_07_900Z-debug-0.log'), NPM_VIEW_OK)
    expect(await reasonFor('Already up to date (1.19.5).')).toBe('')

    await writeFile(join(dir, '2026-12-16T13_32_05_975Z-debug-0.log'), NPM_8_NO_SUCH_VERSION)
    const printed = `npm ERR! code ETARGET
npm ERR! notarget No matching version found for @moonshot-ai/kimi-code@2.10.1.
npm ERR! notarget In most cases you or one of your dependencies are requesting
npm ERR! notarget a package version that doesn't exist.
npm ERR! A complete log of this run can be found in:
npm ERR!     /logs/2026-12-16T13_32_05_975Z-debug-0.log
warning: failed to install @moonshot-ai/kimi-code@2.10.1: update install exited with code 1`
    expect(await reasonFor(printed)).toBe('')
  })

  it('asks npm for the exact release when npm ran without an error and the CLI is still behind', async () => {
    await mkdir(join(dir, 'updater'))
    const logs = join(dir, 'updater')
    // As `codex update` leaves it under an age setting: npm exits 0 after installing an older release.
    await writeFile(
      join(logs, '2026-12-16T14_10_16_000Z-debug-0.log'),
      '8 verbose argv "install" "--global" "@openai/codex"\n62 verbose exit 0\n'
    )
    const reason = (): Promise<string> =>
      npmFailureReason({
        agent: 'codex',
        npm: { dir: logs, env: {} },
        realPath:
          'C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js',
        output: 'Update ran successfully! Please restart Codex.',
        installed: '0.169.0',
        latest: '0.178.0',
        endedOnItsOwn: true
      })

    npm.dryRunLog = NPM_11_TOO_NEW
    npm.root = 'C:\\Users\\dev\\AppData\\Roaming\\npm\\node_modules'
    const [note, shown] = (await reason()).split('\n\n')
    expect(note).toContain('min-release-age=30')
    expect(shown).toBe(
      [
        'npm install --global --dry-run --no-audit --no-fund @openai/codex@0.178.0',
        'npm error code ETARGET',
        'npm error notarget No matching version found for @openai/codex@0.178.0 with a date before 11/16/2026, 6:10:18 AM.',
        "npm error notarget In most cases you or one of your dependencies are requesting a package version that doesn't exist."
      ].join('\n')
    )

    // Another package manager owns this copy, so npm's settings did not hold it back.
    npm.root = 'C:\\nvm4w\\nodejs\\node_modules'
    expect(await reason()).toBe('')
  })
})
