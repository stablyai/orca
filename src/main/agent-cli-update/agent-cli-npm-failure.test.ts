import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Stands in for npm: a dry-run install writes `dryRunLog` where npm would; the rest prints npm 11's answers.
const npm = vi.hoisted(() => {
  const probeEnvs: Record<string, string>[] = []
  return {
    dryRunLog: '',
    dryRunStderr: '',
    root: '',
    userData: '',
    probeEnvs
  }
})
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => npm.userData
}))
vi.mock('@orca/process-host', () => ({
  runProcess: async (spec: { args: string[]; env: Record<string, string> }) => {
    npm.probeEnvs.push(spec.env)
    if (spec.args[0] === 'install') {
      if (spec.env.npm_config_logs_dir && spec.env.npm_config_logs_max !== '0' && npm.dryRunLog) {
        const { mkdir, writeFile } = await import('node:fs/promises')
        await mkdir(spec.env.npm_config_logs_dir, { recursive: true })
        await writeFile(
          `${spec.env.npm_config_logs_dir}/2026-12-16T14_10_18_813Z-debug-0.log`,
          npm.dryRunLog
        )
      }
      return { code: 1, stdout: '', stderr: npm.dryRunStderr, timedOut: false }
    }
    if (spec.args[0] === 'root') {
      return { code: 0, stdout: `${npm.root}\n`, stderr: '', timedOut: false }
    }
    const stdout = spec.args.at(-1) === 'min-release-age' ? '30\n' : 'null\n'
    return { code: 0, stdout, stderr: '', timedOut: false }
  }
}))

import {
  cleanupNpmRunLogs,
  npmFailureReason,
  watchNpmRuns,
  type NpmRunLogs
} from './agent-cli-npm-failure'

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
7 verbose argv "install" "--global" "--dry-run" "--fetch-retries" "0" "@openai/codex@0.178.0"
20 error code ETARGET
21 error notarget No matching version found for @openai/codex@0.178.0 with a date before 11/16/2026, 6:10:18 AM.
22 error notarget In most cases you or one of your dependencies are requesting a package version that doesn't exist.
29 verbose exit 1
`

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agent-cli-npm-failure-'))
  npm.dryRunLog = ''
  npm.dryRunStderr = ''
  npm.root = ''
  npm.userData = join(dir, 'user-data')
  npm.probeEnvs = []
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
        'npm install --global --dry-run --fetch-retries 0 @openai/codex@0.178.0',
        'npm error code ETARGET',
        'npm error notarget No matching version found for @openai/codex@0.178.0 with a date before 11/16/2026, 6:10:18 AM.',
        "npm error notarget In most cases you or one of your dependencies are requesting a package version that doesn't exist."
      ].join('\n')
    )

    // Another package manager owns this copy, so npm's settings did not hold it back.
    npm.root = 'C:\\nvm4w\\nodejs\\node_modules'
    expect(await reason()).toBe('')
  })

  it('respects explicit npm logging policies in env or .npmrc and cleans up temp log folders', async () => {
    const emptyNpmrc = join(dir, 'empty.npmrc')
    const logsMaxNpmrc = join(dir, 'logs-max.npmrc')
    const logsDirNpmrc = join(dir, 'logs-dir.npmrc')
    const globalLogsMaxNpmrc = join(dir, 'global-logs-max.npmrc')
    const ignoredNpmrc = join(dir, 'ignored.npmrc')
    const customLogsDir = join(dir, 'custom-user-logs')
    await mkdir(customLogsDir, { recursive: true })
    await writeFile(
      join(customLogsDir, '2026-12-15T00_00_00_000Z-debug-0.log'),
      NPM_11_REGISTRY_DOWN
    )
    await writeFile(logsMaxNpmrc, 'logs-max = 0 # disabled\n')
    await writeFile(logsDirNpmrc, `logs-dir = "${customLogsDir}"\n`)
    await writeFile(globalLogsMaxNpmrc, 'logs-max=0\n')
    await writeFile(ignoredNpmrc, 'logs_max=0\nLogs-Max=0\nlogs-dir=null\n[section]\nlogs-max=0\n')

    const resetLogsDirNpmrc = join(dir, 'reset-logs-dir.npmrc')
    const compactCommentNpmrc = join(dir, 'compact-comment.npmrc')
    await writeFile(resetLogsDirNpmrc, 'logs-dir=null\n')
    await writeFile(
      compactCommentNpmrc,
      `logs-dir = "${customLogsDir}" # "quoted"\nlogs-max=0#nospace\n`
    )

    const policyEnvs: Record<string, string>[] = [
      { npm_config_logs_max: '0', npm_config_userconfig: emptyNpmrc },
      { NPM_CONFIG_LOGS_MAX: '0', npm_config_userconfig: emptyNpmrc },
      { 'npm_config_logs-max': '0', npm_config_userconfig: emptyNpmrc },
      { npm_config_logs_dir: customLogsDir, npm_config_userconfig: emptyNpmrc },
      { NPM_CONFIG_LOGS_DIR: 'C:\\Logs\\npm', npm_config_userconfig: emptyNpmrc },
      { npm_config_userconfig: logsMaxNpmrc },
      { NPM_CONFIG_USERCONFIG: logsDirNpmrc },
      { npm_config_userconfig: emptyNpmrc, npm_config_globalconfig: globalLogsMaxNpmrc },
      { npm_config_userconfig: compactCommentNpmrc, npm_config_globalconfig: emptyNpmrc }
    ]
    for (const userEnv of policyEnvs) {
      const logs: NpmRunLogs = {}
      const env = await watchNpmRuns(logs, 'opencode', userEnv)
      expect(env).toEqual(userEnv)
      expect(logs.dir).toBeUndefined()
      expect(logs.env).toEqual(userEnv)
    }
    await expect(access(join(npm.userData, 'agent-cli-update-npm-logs'))).rejects.toThrow()

    // `logs-dir=null` in userconfig shadows a globalconfig `logs-dir` back to npm's default.
    const shadowLogs: NpmRunLogs = {}
    const shadowedEnv = await watchNpmRuns(shadowLogs, 'opencode', {
      npm_config_userconfig: resetLogsDirNpmrc,
      npm_config_globalconfig: logsDirNpmrc
    })
    expect(shadowLogs.dir).toBe(join(npm.userData, 'agent-cli-update-npm-logs', 'opencode'))
    expect(shadowedEnv.npm_config_logs_dir).toBe(shadowLogs.dir)
    await cleanupNpmRunLogs(shadowLogs)

    // Custom logs-dir is read-only: only new logs from this update are reported, and old logs stay untouched.
    const customLogs: NpmRunLogs = {}
    await watchNpmRuns(customLogs, 'opencode', { npm_config_userconfig: logsDirNpmrc })
    await writeFile(
      join(customLogsDir, '2026-12-16T14_20_00_000Z-debug-0.log'),
      NPM_8_NO_SUCH_VERSION
    )
    const customReason = await npmFailureReason({
      agent: 'opencode',
      npm: customLogs,
      realPath: '/usr/lib/node_modules/opencode-ai/bin/opencode',
      output: 'Upgrade failed',
      installed: null,
      latest: '1.19.6',
      endedOnItsOwn: true
    })
    expect(customReason).toContain('@moonshot-ai/kimi-code@2.10.1')
    expect(customReason).not.toContain('ECONNREFUSED')
    await cleanupNpmRunLogs(customLogs)
    await access(join(customLogsDir, '2026-12-15T00_00_00_000Z-debug-0.log'))

    // Non-policy npmrc entries (logs_max, [section], logs-dir=null) do not block watching; only logs_dir is set.
    const logs: NpmRunLogs = {}
    const watched = await watchNpmRuns(logs, 'opencode', {
      NPM_CONFIG_LOGS_DIR: '',
      npm_config_userconfig: ignoredNpmrc,
      npm_config_globalconfig: emptyNpmrc
    })
    const expectedDir = join(npm.userData, 'agent-cli-update-npm-logs', 'opencode')
    expect(logs.dir).toBe(expectedDir)
    expect(watched.npm_config_logs_dir).toBe(expectedDir)
    expect(watched.NPM_CONFIG_LOGS_DIR).toBeUndefined()
    expect(watched.npm_config_logs_max).toBeUndefined()
    await access(expectedDir)

    await writeFile(
      join(expectedDir, '2026-12-16T14_10_18_000Z-debug-0.log'),
      NPM_11_REGISTRY_DOWN.replace(
        '/logs/2026-12-16T13_30_08_336Z-debug-0.log',
        join(expectedDir, '2026-12-16T14_10_18_000Z-debug-0.log')
      )
    )
    const reason = await npmFailureReason({
      agent: 'opencode',
      npm: logs,
      realPath: '/usr/lib/node_modules/opencode-ai/bin/opencode',
      output: 'Upgrade failed for npm (exit code 1).',
      installed: null,
      latest: '1.19.6',
      endedOnItsOwn: true
    })
    expect(reason).toContain('npm error code ECONNREFUSED')
    expect(reason).not.toContain('A complete log of this run can be found in:')

    await cleanupNpmRunLogs(logs)
    expect(logs.dir).toBeUndefined()
    await expect(access(expectedDir)).rejects.toThrow()
  })

  it('still explains a silent npm age-gate via dry-run stderr when logs are disabled, without touching user logs-dir', async () => {
    const customLogsDir = join(dir, 'never-clean-me')
    npm.root = '/usr/lib/node_modules'
    npm.dryRunStderr = [
      '\u001b[31mnpm ERR!\u001b[39m code ETARGET',
      'npm ERR! notarget No matching version found for @openai/codex@0.178.0 with a date before 11/16/2026, 6:10:18 AM.',
      "npm ERR! notarget In most cases you or one of your dependencies are requesting a package version that doesn't exist.",
      'npm error Log files were not written due to the config logs-max=0'
    ].join('\n')

    const [note, shown] = (
      await npmFailureReason({
        agent: 'codex',
        npm: { env: { NPM_CONFIG_LOGS_MAX: '0', NPM_CONFIG_LOGS_DIR: customLogsDir } },
        realPath: '/usr/lib/node_modules/@openai/codex/bin/codex.js',
        output: 'Update ran successfully! Please restart Codex.',
        installed: '0.169.0',
        latest: '0.178.0',
        endedOnItsOwn: true
      })
    ).split('\n\n')

    // Every probe with logs_max=0 must point logs_dir to an isolated Orca temp dir so npm never cleans user logs.
    expect(npm.probeEnvs.length).toBeGreaterThan(0)
    for (const probeEnv of npm.probeEnvs) {
      expect(probeEnv.npm_config_logs_max).toBe('0')
      expect(probeEnv.npm_config_logs_dir).toBeTruthy()
      expect(probeEnv.npm_config_logs_dir).not.toBe(customLogsDir)
    }
    expect(note).toBe(
      'Your npm config sets min-release-age=30, which keeps npm from installing releases that are too new, and the latest Codex CLI release is. To update now, change that setting.'
    )
    expect(shown).toBe(
      [
        'npm install --global --dry-run --fetch-retries=0 @openai/codex@0.178.0',
        'npm error code ETARGET',
        'npm error notarget No matching version found for @openai/codex@0.178.0 with a date before 11/16/2026, 6:10:18 AM.',
        "npm error notarget In most cases you or one of your dependencies are requesting a package version that doesn't exist."
      ].join('\n')
    )
  })

  it('distinguishes dependency age-gate refusals from target release refusals across scoped, unscoped, and wrapper paths', async () => {
    npm.root = '/usr/lib/node_modules'
    for (const [depSpec, depName] of [
      ['@scope/some-dep@^2.0.0', '@scope/some-dep'],
      ['some-dep@>=2.0.0 <3.0.0', 'some-dep']
    ] as const) {
      const logDir = await mkdtemp(join(dir, 'dep-age-'))
      await writeFile(
        join(logDir, '2026-12-16T14_10_18_000Z-debug-0.log'),
        `6 verbose title npm install @openai/codex@0.178.0
7 verbose argv "install" "--global" "@openai/codex@0.178.0"
20 error code ETARGET
21 error notarget No matching version found for ${depSpec} with a date before 11/16/2026, 6:10:18 AM.
22 error notarget In most cases you or one of your dependencies are requesting a package version that doesn't exist.
29 verbose exit 1
`
      )

      const [note] = (
        await npmFailureReason({
          agent: 'codex',
          npm: { dir: logDir, env: {} },
          realPath: '/usr/lib/node_modules/@openai/codex/bin/codex.js',
          output: 'Update failed',
          installed: '0.169.0',
          latest: '0.178.0',
          endedOnItsOwn: true
        })
      ).split('\n\n')

      expect(note).toBe(
        `Your npm config sets min-release-age=30, which keeps npm from installing releases that are too new, and a package needed to update Codex CLI (${depName}) is. To update now, change that setting.`
      )
    }

    // Wrapper or nested path outside npm root still recognizes the target package from the failed install command,
    // even when flags precede the subcommand or quote paths containing spaces.
    npm.root = ''
    const wrapperLogDir = await mkdtemp(join(dir, 'wrapper-age-'))
    await writeFile(
      join(wrapperLogDir, '2026-12-16T14_10_18_000Z-debug-0.log'),
      `7 verbose argv "--location" "global" "--prefix" "C:\\Program Files\\my app" "install" "opencode-ai@1.19.6"
20 error code ETARGET
21 error notarget No matching version found for opencode-ai@1.19.6 with a date before 11/16/2026, 6:10:18 AM.
29 verbose exit 1
`
    )
    const [wrapperNote] = (
      await npmFailureReason({
        agent: 'opencode',
        npm: { dir: wrapperLogDir, env: {} },
        realPath: '/custom/node_modules/opencode-ai/node_modules/opencode-linux-x64/bin/opencode',
        output: 'Update failed',
        installed: '1.19.5',
        latest: '1.19.6',
        endedOnItsOwn: true
      })
    ).split('\n\n')
    expect(wrapperNote).toBe(
      'Your npm config sets min-release-age=30, which keeps npm from installing releases that are too new, and the latest OpenCode release is. To update now, change that setting.'
    )
  })
})
