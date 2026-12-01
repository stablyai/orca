import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import type { InitializeResponse } from '../../../acp/generated/acp-protocol.generated'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'
import { prepareHostAntigravityAcpLaunch } from './antigravity-usage-host-program'
import {
  antigravitySupportsAcpQuota,
  parseAntigravityAcpQuotaResponse
} from './antigravity-usage-response'

const RecordedEventSchema = z.looseObject({
  event: z.string(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  argv: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string().optional()).optional()
})

async function readRecordedEvents(recordPath: string) {
  const text = await readFile(recordPath, 'utf8')
  return text
    .trim()
    .split('\n')
    .map((line) => RecordedEventSchema.parse(JSON.parse(line)))
}

const FALLBACK_NOW_MS = Date.parse('2026-11-28T21:00:00.000Z')

const hostProbe = {
  resolveEnvironment: async () => ({ PATH: '/usr/bin', NO_PROXY: 'corp.internal' }),
  platform: process.platform,
  now: () => FALLBACK_NOW_MS
}

function scriptedAcpAgentBody(config: {
  recordPath?: string
  advertiseQuota: boolean
  quotaResult?: unknown
  quotaError?: { code: number; message: string }
}): string {
  return `const fs = require('node:fs')
const readline = require('node:readline')
const config = ${JSON.stringify(config)}
if (config.recordPath) {
  fs.appendFileSync(
    config.recordPath,
    JSON.stringify({
      event: 'spawn',
      argv: process.argv.slice(2),
      env: {
        HTTPS_PROXY: process.env.HTTPS_PROXY,
        NO_PROXY: process.env.NO_PROXY,
        AGY_CLI_DISABLE_AUTO_UPDATE: process.env.AGY_CLI_DISABLE_AUTO_UPDATE
      }
    }) + '\\n'
  )
}
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('close', () => process.exit(0))
rl.on('line', (line) => {
  if (!line.trim()) return
  const msg = JSON.parse(line)
  if (config.recordPath) {
    fs.appendFileSync(
      config.recordPath,
      JSON.stringify({ event: 'request', method: msg.method, params: msg.params }) + '\\n'
    )
  }
  if (msg.method === 'initialize') {
    const capabilities = config.advertiseQuota
      ? { _meta: { antigravity: { quota: true } } }
      : { _meta: { antigravity: { tier: true } } }
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.6.0' },
          agentCapabilities: capabilities
        }
      }) + '\\n'
    )
    return
  }
  if (msg.method === '_antigravity/quota') {
    if (config.quotaError) {
      process.stdout.write(
        JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: config.quotaError }) + '\\n'
      )
    } else {
      process.stdout.write(
        JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: config.quotaResult }) + '\\n'
      )
    }
    return
  }
  process.stdout.write(
    JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: 'Method not found' }
    }) + '\\n'
  )
})
`
}

async function writeScriptedAgy(
  dir: string,
  name: string,
  config: Parameters<typeof scriptedAcpAgentBody>[0]
): Promise<string> {
  const body = scriptedAcpAgentBody(config)
  if (process.platform === 'win32') {
    const jsPath = path.join(dir, `${name}.cjs`)
    const cmdPath = path.join(dir, `${name}.cmd`)
    await writeFile(jsPath, body, 'utf8')
    await writeFile(
      cmdPath,
      `@echo off\r\nREM ${config.advertiseQuota ? 'quota-enabled' : 'no-quota'}\r\n"${process.execPath}" "${jsPath}" %*\r\n`,
      'utf8'
    )
    return cmdPath
  }
  const scriptPath = path.join(dir, name)
  await writeFile(scriptPath, `#!${process.execPath}\n${body}`, 'utf8')
  await chmod(scriptPath, 0o755)
  return scriptPath
}

it('recognizes only explicit boolean _meta.antigravity.quota capability metadata', () => {
  const init = (antigravity: unknown): InitializeResponse => ({
    protocolVersion: 1,
    agentCapabilities: antigravity === undefined ? {} : { _meta: { antigravity } }
  })
  expect(antigravitySupportsAcpQuota(init(undefined))).toBe(false)
  expect(antigravitySupportsAcpQuota(init({ tier: true }))).toBe(false)
  expect(antigravitySupportsAcpQuota(init({ quota: 'true' }))).toBe(false)
  expect(antigravitySupportsAcpQuota(init({ quota: true }))).toBe(true)
})

it('parses ACP quota groups, suppresses untouched/sentinel resets, and keeps positive remaining below 100%', () => {
  const reading = parseAntigravityAcpQuotaResponse(
    {
      supported: true,
      checkedAt: '2026-11-28T20:00:00Z',
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            {
              bucketId: 'gemini-weekly',
              displayName: 'Weekly Limit Remaining',
              description: 'Refreshes weekly.',
              window: 'weekly',
              remainingFraction: 0.8,
              resetTime: '2026-12-03T08:22:00Z'
            },
            {
              bucketId: 'gemini-5h',
              displayName: 'Five Hour Limit',
              window: '5h',
              remainingFraction: 1,
              // Untouched full-window rolling reset is suppressed until usage starts.
              resetTime: '2026-11-29T01:00:20Z'
            },
            {
              bucketId: 'gemini-disabled',
              displayName: 'Disabled Limit',
              window: '5h',
              remainingFraction: 0.5,
              disabled: true
            }
          ]
        },
        {
          displayName: 'Claude and GPT models',
          buckets: [
            {
              bucketId: '3p-5h',
              displayName: 'Five Hour Limit',
              window: '5h',
              remainingFraction: 0,
              resetTime: '2026-11-28T23:15:00Z'
            },
            {
              bucketId: '3p-weekly',
              displayName: 'Weekly Limit',
              window: 'weekly',
              remainingFraction: 1,
              resetTime: '1970-01-01T00:00:00Z'
            },
            {
              bucketId: 'counted-only',
              displayName: 'Counted',
              remainingAmount: 50
            }
          ]
        },
        {
          displayName: 'Gemini Enterprise Quota',
          buckets: [
            {
              bucketId: 'gemini-daily',
              displayName: 'Daily Limit',
              window: 'daily',
              remainingFraction: 0.0000001
            }
          ]
        }
      ]
    },
    FALLBACK_NOW_MS
  )

  expect(reading).not.toBeNull()
  expect(reading?.supported).toBe(true)
  if (!reading || !reading.supported) {
    return
  }
  expect(reading.checkedAtMs).toBe(Date.parse('2026-11-28T20:00:00Z'))
  expect(reading.session).toEqual({
    usedPercent: 100,
    windowMinutes: 300,
    resetsAt: Date.parse('2026-11-28T23:15:00Z'),
    resetDescription: null
  })
  expect(reading.weekly).toEqual({
    usedPercent: 20,
    windowMinutes: 10_080,
    resetsAt: Date.parse('2026-12-03T08:22:00Z'),
    resetDescription: null
  })
  expect(reading.buckets).toEqual([
    {
      id: 'gemini-weekly',
      name: 'Gemini Models · Weekly',
      group: 'Gemini Models',
      windowName: 'Weekly Limit Remaining',
      usedPercent: 20,
      windowMinutes: 10_080,
      resetsAt: Date.parse('2026-12-03T08:22:00Z'),
      resetDescription: null
    },
    {
      id: 'gemini-5h',
      name: 'Gemini Models · Five Hour Limit',
      group: 'Gemini Models',
      windowName: 'Five Hour Limit',
      usedPercent: 0,
      windowMinutes: 300,
      resetsAt: null,
      resetDescription: null
    },
    {
      id: '3p-5h',
      name: 'Claude and GPT models · Five Hour Limit',
      group: 'Claude and GPT models',
      windowName: 'Five Hour Limit',
      usedPercent: 100,
      windowMinutes: 300,
      resetsAt: Date.parse('2026-11-28T23:15:00Z'),
      resetDescription: null
    },
    {
      id: '3p-weekly',
      name: 'Claude and GPT models · Weekly Limit',
      group: 'Claude and GPT models',
      windowName: 'Weekly Limit',
      usedPercent: 0,
      windowMinutes: 10_080,
      resetsAt: null,
      resetDescription: null
    },
    {
      id: 'gemini-daily',
      name: 'Gemini Enterprise Quota',
      group: 'Gemini Enterprise Quota',
      windowName: 'Daily Limit',
      usedPercent: 99,
      windowMinutes: 1_440,
      resetsAt: null,
      resetDescription: null
    }
  ])

  expect(
    parseAntigravityAcpQuotaResponse(
      { supported: false, checkedAt: '2026-11-28T20:00:00Z', groups: [] },
      FALLBACK_NOW_MS
    )
  ).toEqual({
    supported: false,
    checkedAtMs: Date.parse('2026-11-28T20:00:00Z'),
    description: null
  })
  expect(parseAntigravityAcpQuotaResponse({ unexpected: true }, FALLBACK_NOW_MS)).toBeNull()
})

it('reads quota over sessionless ACP, forwards Settings proxy env, and never opens a session', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agy-acp-quota-ok-'))
  try {
    const recordPath = path.join(root, 'requests.ndjson')
    const agyPath = await writeScriptedAgy(root, 'agy', {
      recordPath,
      advertiseQuota: true,
      quotaResult: {
        supported: true,
        checkedAt: '2026-11-28T20:00:00Z',
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              {
                bucketId: 'gemini-weekly',
                displayName: 'Weekly Limit',
                window: 'weekly',
                remainingFraction: 0.66,
                resetTime: '2026-12-07T00:00:00Z'
              }
            ]
          }
        ]
      }
    })

    const limits = await fetchAntigravityRateLimits({
      ...hostProbe,
      resolveCommand: async () => agyPath,
      networkProxySettings: {
        httpProxyUrl: 'http://proxy.example:3128',
        httpProxyBypassRules: 'localhost'
      }
    })

    expect(limits.status).toBe('ok')
    expect(limits.weekly?.usedPercent).toBe(34)
    expect(limits.buckets).toEqual([
      expect.objectContaining({
        name: 'Gemini Models',
        group: 'Gemini Models',
        usedPercent: 34,
        windowMinutes: 10_080
      })
    ])
    expect(limits.usageMetadata).toEqual(
      expect.objectContaining({
        credentialSource: 'antigravity-acp',
        authProvenance: 'host'
      })
    )

    const log = await readRecordedEvents(recordPath)
    expect(log[0]).toEqual({
      event: 'spawn',
      argv: ['acp'],
      env: {
        HTTPS_PROXY: 'http://proxy.example:3128',
        NO_PROXY: 'corp.internal,localhost',
        AGY_CLI_DISABLE_AUTO_UPDATE: 'true'
      }
    })
    expect(log.slice(1)).toEqual([
      expect.objectContaining({ event: 'request', method: 'initialize' }),
      { event: 'request', method: '_antigravity/quota', params: { refresh: true } }
    ])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('skips _antigravity/quota for unadvertised binaries, caches by fingerprint, and re-probes after upgrade', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agy-acp-quota-cache-'))
  try {
    const recordPath = path.join(root, 'requests.ndjson')
    const agyPath = await writeScriptedAgy(root, 'agy', {
      recordPath,
      advertiseQuota: false
    })

    const first = await fetchAntigravityRateLimits({
      ...hostProbe,
      resolveCommand: async () => agyPath
    })
    const second = await fetchAntigravityRateLimits({
      ...hostProbe,
      resolveCommand: async () => agyPath
    })

    expect(first.status).toBe('unavailable')
    expect(first.usageMetadata?.failureKind).toBe('usage-unavailable')
    expect(second.status).toBe('unavailable')
    expect(second.usageMetadata?.failureKind).toBe('usage-unavailable')

    const beforeUpgrade = await readRecordedEvents(recordPath)
    expect(beforeUpgrade.filter((entry) => entry.event === 'spawn')).toHaveLength(1)
    expect(beforeUpgrade.map((entry) => entry.method).filter(Boolean)).toEqual(['initialize'])

    // Upgrading the binary on disk changes its stat fingerprint and triggers a fresh ACP check.
    await writeScriptedAgy(root, 'agy', {
      recordPath,
      advertiseQuota: true,
      quotaResult: {
        supported: true,
        checkedAt: '2026-11-28T20:05:00Z',
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              {
                bucketId: 'gemini-5h',
                displayName: 'Five Hour Limit',
                window: '5h',
                remainingFraction: 0.75,
                resetTime: '2026-11-28T23:00:00Z'
              }
            ]
          }
        ]
      }
    })

    const afterUpgrade = await fetchAntigravityRateLimits({
      ...hostProbe,
      resolveCommand: async () => agyPath
    })
    expect(afterUpgrade.status).toBe('ok')
    expect(afterUpgrade.session?.usedPercent).toBe(25)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('classifies ACP -32000 sign-in required, -32601 unsupported, supported: false, and malformed replies', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agy-acp-quota-errors-'))
  try {
    const authRequiredPath = await writeScriptedAgy(root, 'agy-auth', {
      advertiseQuota: true,
      quotaError: { code: -32000, message: 'Authentication required' }
    })
    const signedOut = await fetchAntigravityRateLimits({
      ...hostProbe,
      resolveCommand: async () => authRequiredPath
    })
    expect(signedOut.status).toBe('unavailable')
    expect(signedOut.usageMetadata?.failureKind).toBe('missing-credentials')

    const methodNotFoundPath = await writeScriptedAgy(root, 'agy-nomethod', {
      advertiseQuota: true,
      quotaError: { code: -32601, message: 'Method not found' }
    })
    const methodNotFound = await fetchAntigravityRateLimits({
      ...hostProbe,
      resolveCommand: async () => methodNotFoundPath
    })
    expect(methodNotFound.status).toBe('unavailable')
    expect(methodNotFound.usageMetadata?.failureKind).toBe('usage-unavailable')

    const unsupportedAuthPath = await writeScriptedAgy(root, 'agy-apikey', {
      advertiseQuota: true,
      quotaResult: { supported: false, checkedAt: '2026-11-28T20:00:00Z', groups: [] }
    })
    const unsupportedAuth = await fetchAntigravityRateLimits({
      ...hostProbe,
      resolveCommand: async () => unsupportedAuthPath
    })
    expect(unsupportedAuth.status).toBe('unavailable')
    expect(unsupportedAuth.usageMetadata?.failureKind).toBe('usage-unavailable')

    const malformedPath = await writeScriptedAgy(root, 'agy-malformed', {
      advertiseQuota: true,
      quotaResult: { unexpected: true }
    })
    const malformed = await fetchAntigravityRateLimits({
      ...hostProbe,
      resolveCommand: async () => malformedPath
    })
    expect(malformed.status).toBe('error')
    expect(malformed.usageMetadata?.failureKind).toBe('parse')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reports cli-unavailable without spawning when agy is absent from PATH', async () => {
  const limits = await fetchAntigravityRateLimits({
    ...hostProbe,
    resolveCommand: async () => null
  })
  expect(limits.status).toBe('unavailable')
  expect(limits.usageMetadata?.failureKind).toBe('cli-unavailable')
})

it('discovers native Windows agy in LOCALAPPDATA when absent from PATH and scrubs lowercase updater env', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'agy-win-discovery-'))
  try {
    const emptyBin = path.join(root, 'empty-bin')
    const localAppData = path.join(root, 'LocalAppData')
    const agyBinDir = path.join(localAppData, 'agy', 'bin')
    const agyExe = path.join(agyBinDir, 'agy.exe')
    await mkdir(emptyBin, { recursive: true })
    await mkdir(agyBinDir, { recursive: true })
    await writeFile(agyExe, '')

    const launch = await prepareHostAntigravityAcpLaunch('agy', {
      platform: 'win32',
      resolveEnvironment: async () => ({
        Path: emptyBin,
        LOCALAPPDATA: localAppData,
        USERPROFILE: path.join(root, 'Profile'),
        PATHEXT: '.exe;.cmd',
        agy_cli_disable_auto_update: 'false'
      })
    })

    expect(launch?.command).toBe(agyExe)
    expect(launch?.args).toEqual(['acp'])
    expect(launch?.env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true')
    expect(launch && 'agy_cli_disable_auto_update' in launch.env).toBe(false)
    expect(launch?.envToDelete).toContain('agy_cli_disable_auto_update')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
