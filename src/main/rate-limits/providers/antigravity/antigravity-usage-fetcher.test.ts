import { mkdir, mkdtemp, readdir, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProcessResult } from '@orca/process-host/process-spec'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '#shared/app-lifecycle/app-environment'
import { removeTree } from '#shared/file-write/windows-transient-lock-removal'
import { describe, expect, it } from 'vitest'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'

const VERSION_STDOUT = '1.5.26\n'
const USAGE_STDOUT =
  '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.8,"reset_time":"2026-12-12T00:00:00Z","disabled":false}]}]}}}\n'

const probeResult = (stdout: string): ProcessResult => ({
  code: 0,
  signal: null,
  stdout,
  stderr: '',
  timedOut: false
})

describe('Antigravity usage proxy env', () => {
  it('passes agentDefaultEnv.antigravity proxy variables to the host agy usage probe, layered over app proxy settings', async () => {
    const usageEnvs: NodeJS.ProcessEnv[] = []
    const runUsage = async (
      shellEnv: NodeJS.ProcessEnv,
      antigravityEnv: Record<string, string>,
      appProxyUrl = ''
    ): Promise<NodeJS.ProcessEnv> => {
      usageEnvs.length = 0
      const result = await fetchAntigravityRateLimits({
        platform: 'linux',
        resolveEnvironment: async () => shellEnv,
        resolveCommand: async () => '/usr/bin/agy',
        checkCredentialPresence: async () => 'present',
        runCommand: async (spec) => {
          if (spec.args?.[0] === '--version') {
            return probeResult(VERSION_STDOUT)
          }
          usageEnvs.push(spec.env ?? {})
          return probeResult(USAGE_STDOUT)
        },
        networkProxySettings: {
          httpProxyUrl: appProxyUrl,
          httpProxyBypassRules: '',
          agentDefaultEnv: { antigravity: antigravityEnv }
        },
        now: () => 1_700_000_000_000
      })
      expect(result.status).toBe('ok')
      expect(usageEnvs).toHaveLength(1)
      return usageEnvs[0]!
    }

    const inheritedShell = {
      PATH: '/usr/bin',
      HOME: '/home/qa',
      https_proxy: 'http://127.0.0.1:9999'
    }
    const agentEnv = await runUsage(
      inheritedShell,
      {
        HTTPS_PROXY: 'http://127.0.0.1:8787',
        HTTP_PROXY: 'http://127.0.0.1:8788',
        ALL_PROXY: 'socks5://127.0.0.1:1080',
        NO_PROXY: 'localhost,.local'
      },
      'http://127.0.0.1:8080'
    )
    expect(agentEnv.HTTPS_PROXY).toBe('http://127.0.0.1:8787')
    expect(agentEnv.https_proxy).toBe('http://127.0.0.1:8787')
    expect(agentEnv.HTTP_PROXY).toBe('http://127.0.0.1:8788')
    expect(agentEnv.http_proxy).toBe('http://127.0.0.1:8788')
    expect(agentEnv.ALL_PROXY).toBe('socks5://127.0.0.1:1080')
    expect(agentEnv.NO_PROXY).toBe('localhost,.local')

    // An HTTP_PROXY-only override keeps the app-wide HTTPS_PROXY for agy's https:// endpoints (#77164).
    const layeredEnv = await runUsage(
      { PATH: '/usr/bin', HOME: '/home/qa' },
      { HTTP_PROXY: 'http://127.0.0.1:8788' },
      'http://127.0.0.1:8080'
    )
    expect(layeredEnv.HTTP_PROXY).toBe('http://127.0.0.1:8788')
    expect(layeredEnv.HTTPS_PROXY).toBe('http://127.0.0.1:8080')
  })
})

describe('Antigravity usage check home', () => {
  // Data loss: a check on the person's own home empties saved MCP tool lists; one on another home
  // must not hold a login, or let agy move the shared one there.
  it('runs without MCP servers or a place for the login, for a keyring login only', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'agy-usage-home-')))
    const userData = join(root, 'orca')
    const gemini = join(root, '.gemini')
    const previous = hasAppEnvironment() ? getAppEnvironment() : null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getPath is read.
    setAppEnvironment({ getPath: () => userData } as unknown as AppEnvironment)
    const check = async (
      inKeyring: boolean,
      whileRunning: (home: string) => Promise<void>,
      beforeRun?: () => Promise<void>
    ) => {
      let args: readonly string[] = []
      const result = await fetchAntigravityRateLimits({
        resolveEnvironment: async () => ({ HOME: root, USERPROFILE: root }),
        resolveCommand: async () => join(root, 'agy'),
        checkCredentialPresence: async ({ onLoginOnlyInKeyring }) => {
          if (inKeyring) {
            onLoginOnlyInKeyring?.()
          }
          return 'present'
        },
        runCommand: async (spec) => {
          if (spec.args?.[0] === '--version') {
            await beforeRun?.()
            return probeResult(VERSION_STDOUT)
          }
          args = spec.args ?? []
          await whileRunning(args[1]!)
          return probeResult(USAGE_STDOUT)
        }
      })
      expect(result.status).toBe('ok')
      return args
    }

    try {
      await mkdir(join(gemini, 'antigravity-cli'), { recursive: true })
      await mkdir(join(gemini, 'config'))
      await writeFile(join(gemini, 'config', 'mcp_config.json'), '{}')
      await writeFile(join(gemini, 'config', 'config.json'), '{"gateway":"https://gw.example"}')

      let home = ''
      const args = await check(true, async (own) => {
        home = own
        expect(await readdir(join(own, 'config'))).toEqual(['config.json'])
        await expect(
          writeFile(join(own, 'antigravity-cli', 'antigravity-oauth-token'), 'moved')
        ).rejects.toThrow()
      })
      expect(args).toEqual([
        '--gemini_dir',
        home,
        '--app_data_dir',
        'antigravity-cli',
        'usage',
        '--output-format',
        'json'
      ])
      expect(home.startsWith(userData)).toBe(true)
      expect(await readdir(join(userData, 'agy-discovery'))).toEqual([])

      const personalHome = ['usage', '--output-format', 'json']
      expect(await check(false, async () => {})).toEqual(personalHome)

      // Another agy moved the login to a file after Orca looked.
      const token = join(gemini, 'antigravity-cli', 'antigravity-oauth-token')
      const moved = () => writeFile(token, '{}', { mode: 0o600 })
      expect(await check(true, async () => {}, moved)).toEqual(personalHome)
      expect(await readdir(join(userData, 'agy-discovery'))).toEqual([])
    } finally {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: null is how an unset one is stored.
      setAppEnvironment(previous as unknown as AppEnvironment)
      await removeTree(root)
    }
  })
})
