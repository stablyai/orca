import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { setAppEnvironment, type AppEnvironment } from '#shared/app-lifecycle/app-environment'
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
  // Data loss: a copied login loses a replaced refresh token, and a link here lets an uninstall wipe ~/.gemini.
  it('renews the real login, and deleting Orca data keeps the real Antigravity data', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'agy-usage-home-')))
    const userData = join(root, 'orca')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getPath is read.
    setAppEnvironment({ getPath: () => userData } as unknown as AppEnvironment)
    const makePerson = async (name: string, gateway: string | null) => {
      const gemini = join(root, name, '.gemini')
      await mkdir(join(gemini, 'antigravity-cli', 'mcp', 'docs'), { recursive: true })
      await mkdir(join(gemini, 'config'))
      await writeFile(join(gemini, 'antigravity-cli', 'antigravity-oauth-token'), 'old')
      await writeFile(join(gemini, 'antigravity-cli', 'mcp', 'docs', 'search.json'), '{}')
      await writeFile(join(gemini, 'config', 'mcp_config.json'), '{}')
      if (gateway) {
        await writeFile(join(gemini, 'config', 'config.json'), gateway)
      }
      return gemini
    }
    const check = async (name: string) => {
      let args: readonly string[] = []
      let config: string[] = []
      let gateway: string | null = null
      const home = join(root, name)
      const result = await fetchAntigravityRateLimits({
        resolveEnvironment: async () => ({ HOME: home, USERPROFILE: home }),
        resolveCommand: async () => join(root, 'agy'),
        checkCredentialPresence: async () => 'present',
        runCommand: async (spec) => {
          if (spec.args?.[0] === '--version') {
            return probeResult(VERSION_STDOUT)
          }
          args = spec.args ?? []
          if (args[0] === '--gemini_dir') {
            config = (await readdir(join(args[1]!, 'config'))).sort()
            gateway = await readFile(join(args[1]!, 'config', 'config.json'), 'utf8').catch(
              () => null
            )
            await writeFile(join(args[1]!, args[3]!, 'antigravity-oauth-token'), 'renewed')
          }
          return probeResult(USAGE_STDOUT)
        }
      })
      expect(result.status).toBe('ok')
      return { args, config, gateway }
    }
    const login = (gemini: string) =>
      readFile(join(gemini, 'antigravity-cli', 'antigravity-oauth-token'), 'utf8')

    try {
      const first = await makePerson('first', '{"gateway":"https://gateway.example"}')
      const second = await makePerson('second', null)

      const [ran] = await Promise.all([check('first'), check('first')])
      expect(ran.args.slice(-3)).toEqual(['usage', '--output-format', 'json'])
      // The other check may still have a temporary file here.
      expect(ran.config).toEqual(expect.arrayContaining(['.migrated', 'config.json']))
      expect(ran.config).not.toContain('mcp_config.json')
      expect(ran.gateway).toBe('{"gateway":"https://gateway.example"}')
      expect(await login(first)).toBe('renewed')
      expect(await login(second)).toBe('old')

      expect(await check('second')).toMatchObject({ config: ['.migrated'], gateway: null })
      expect(await login(second)).toBe('renewed')

      const kept = await readdir(userData, { recursive: true })
      const stats = await Promise.all(kept.map((entry) => lstat(join(userData, entry))))
      expect(stats.some((entry) => entry.isSymbolicLink())).toBe(false)
      await removeTree(userData)
      for (const gemini of [first, second]) {
        expect(await login(gemini)).toBe('renewed')
        expect(await readdir(join(gemini, 'antigravity-cli', 'mcp', 'docs'))).toEqual([
          'search.json'
        ])
      }

      await writeFile(userData, 'blocks the folder')
      expect((await check('first')).args).toEqual(['usage', '--output-format', 'json'])
    } finally {
      await removeTree(root)
    }
  })
})
