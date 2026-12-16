import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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
12 error code ELSPROBLEMS
13 error extraneous: left-pad@1.3.0 /usr/lib/node_modules/left-pad
16 verbose exit 1
`
const NPM_VIEW_OK = `7 verbose title npm view opencode-ai version
12 http fetch GET 200 https://registry.npmjs.org/opencode-ai 81ms (cache revalidated)
17 verbose exit 0
18 info ok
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
  it("recovers each failed npm command's errors from the update's logs, without a thrown error's stack", async () => {
    await writeFile(join(dir, '2026-12-16T13_30_07_100Z-debug-0.log'), NPM_LS_TREE_PROBLEMS)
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
        'npm install opencode-ai@1.19.6',
        'npm error code ECONNREFUSED',
        'npm error syscall connect',
        'npm error errno ECONNREFUSED',
        'npm error FetchError: request to http://127.0.0.1:9/opencode-ai failed, reason: connect ECONNREFUSED 127.0.0.1:9',
        'npm error',
        "npm error If you are behind a proxy, please make sure that the 'proxy' config is set properly.  See: 'npm help config'",
        'npm error A complete log of this run can be found in: /logs/2026-12-16T13_30_08_336Z-debug-0.log',
        'npm install @moonshot-ai/kimi-code@2.10.1',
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
})
