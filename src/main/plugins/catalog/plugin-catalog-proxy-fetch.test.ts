import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setMainHttpClient, type MainHttpClient } from '../../network/http-client'
import {
  fetchPluginInstallStats,
  PLUGIN_INSTALL_STATS_URL,
  PluginInstallStatsService
} from './plugin-install-stats-service'
import {
  fetchPluginKillList,
  PLUGIN_KILL_LIST_URL,
  PluginKillListService
} from './plugin-kill-list-service'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

const SAMPLE_KILL_LIST = {
  version: 1,
  generatedAt: '2026-12-26T00:00:00Z',
  plugins: [
    {
      pluginKey: 'acme.blocked-plugin',
      reason: 'revoked for testing'
    }
  ]
}

const SAMPLE_INSTALL_STATS = {
  schemaVersion: 1,
  generatedAt: '2026-12-26T00:00:00Z',
  plugins: {
    'stablyai.sample-plugin': { installs: 42 }
  }
}

describe('plugin catalog proxy-aware HTTP fetch', () => {
  const tempDirs: string[] = []

  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-plugin-catalog-proxy-'))
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    setMainHttpClient(null)
    vi.unstubAllGlobals()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('routes fetchPluginKillList and fetchPluginInstallStats through the main proxy-aware HTTP client', async () => {
    const directFetch = vi.fn(() => Promise.reject(new Error('unexpected direct global fetch')))
    vi.stubGlobal('fetch', directFetch)

    const calls: { url: string; init: RequestInit | undefined }[] = []
    const client: MainHttpClient = {
      proxySession: () => null,
      fetch: async (url, init) => {
        calls.push({ url, init })
        if (url === PLUGIN_KILL_LIST_URL) {
          return jsonResponse(SAMPLE_KILL_LIST)
        }
        if (url === PLUGIN_INSTALL_STATS_URL) {
          return jsonResponse(SAMPLE_INSTALL_STATS)
        }
        throw new Error(`Unexpected URL: ${url}`)
      }
    }
    setMainHttpClient(client)

    const killList = await fetchPluginKillList()
    const stats = await fetchPluginInstallStats()

    expect(directFetch).not.toHaveBeenCalled()
    expect(killList.plugins).toHaveLength(1)
    expect(killList.plugins[0]?.pluginKey).toBe('acme.blocked-plugin')
    expect(stats.installs).toEqual({ 'stablyai.sample-plugin': 42 })

    expect(calls.map((call) => call.url)).toEqual([PLUGIN_KILL_LIST_URL, PLUGIN_INSTALL_STATS_URL])
    for (const call of calls) {
      expect(call.init?.credentials).toBe('omit')
      expect(call.init?.cache).toBe('no-store')
      expect(call.init?.signal).toBeInstanceOf(AbortSignal)
    }
  })

  it('routes default PluginKillListService and PluginInstallStatsService refreshes through the main HTTP client', async () => {
    const directFetch = vi.fn(() => Promise.reject(new Error('unexpected direct global fetch')))
    vi.stubGlobal('fetch', directFetch)

    const requestedUrls: string[] = []
    setMainHttpClient({
      proxySession: () => null,
      fetch: async (url) => {
        requestedUrls.push(url)
        if (url === PLUGIN_KILL_LIST_URL) {
          return jsonResponse(SAMPLE_KILL_LIST)
        }
        if (url === PLUGIN_INSTALL_STATS_URL) {
          return jsonResponse(SAMPLE_INSTALL_STATS)
        }
        throw new Error(`Unexpected URL: ${url}`)
      }
    })

    const dataDir = makeTempDir()
    const killListService = new PluginKillListService({ pluginsDataDir: dataDir })
    await killListService.refresh()
    expect(killListService.reason('acme.blocked-plugin')).toBe('revoked for testing')

    const installStatsService = new PluginInstallStatsService({
      pluginsDataDir: dataDir,
      isFetchAllowed: () => true
    })
    await installStatsService.getInstallCounts()
    await installStatsService.settled()
    expect(await installStatsService.getInstallCounts()).toEqual({ 'stablyai.sample-plugin': 42 })

    expect(directFetch).not.toHaveBeenCalled()
    expect(requestedUrls).toEqual([PLUGIN_KILL_LIST_URL, PLUGIN_INSTALL_STATS_URL])
  })

  it('still honors an explicit fetcher override when passed directly', async () => {
    const mainFetch = vi.fn(() => Promise.reject(new Error('should not call main HTTP client')))
    setMainHttpClient({ proxySession: () => null, fetch: mainFetch })

    const customFetch: typeof fetch = async (input) => {
      const url = String(input)
      if (url === PLUGIN_KILL_LIST_URL) {
        return jsonResponse(SAMPLE_KILL_LIST)
      }
      return jsonResponse(SAMPLE_INSTALL_STATS)
    }

    const killList = await fetchPluginKillList(customFetch)
    const stats = await fetchPluginInstallStats(customFetch)

    expect(mainFetch).not.toHaveBeenCalled()
    expect(killList.plugins[0]?.pluginKey).toBe('acme.blocked-plugin')
    expect(stats.installs).toEqual({ 'stablyai.sample-plugin': 42 })
  })
})
