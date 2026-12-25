import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { EXPIRING_AGENT_MODEL_LISTING_TTL_MS } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { createAgentModelCatalogFilePersistence } from '../../native-chat/agent-model-catalog/agent-model-catalog-persistence'
import { AgentModelCatalogProbeError } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import {
  AGENT_MODEL_CATALOG_FAILURE_TTL_MS,
  AgentModelCatalogStore
} from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { createClaudeModelCatalogProbe } from './claude-model-catalog-probe'

it('re-stamps the Claude catalog when the gateway model cache changes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-catalog-stamp-'))
  try {
    const executable = join(root, process.platform === 'win32' ? 'claude.cmd' : 'claude')
    await writeFile(executable, '', { mode: 0o755 })
    const accountDir = join(root, 'account')
    const gatewayModels = join(accountDir, 'cache', 'gateway-models.json')
    await mkdir(join(accountDir, 'cache'), { recursive: true })
    await writeFile(join(accountDir, 'settings.json'), '{}')
    const probe = createClaudeModelCatalogProbe({
      resolveInheritedEnv: async () => ({ PATH: root }),
      resolveCommand: () => ({ command: executable, prefixArgs: [] }),
      resolveAuthPolicy: () => ({ account: 'system' })
    })
    const stamp = async () =>
      (
        await probe.resolveLegacy?.(
          agentSessionAccountHome({ accountHomeVariable: 'CLAUDE_CONFIG_DIR' }, accountDir),
          undefined,
          'snapshot'
        )
      )?.inputStamp

    const missing = await stamp()
    const listing = '{"baseUrl":"http://gw","fetchedAt":1,"models":[{"id":"claude-a"}]}'
    await writeFile(gatewayModels, listing)
    const cached = await stamp()
    expect(cached).not.toBe(missing)
    await writeFile(gatewayModels, listing)
    expect(await stamp()).toBe(cached)
    await writeFile(
      gatewayModels,
      '{"baseUrl":"http://gw","fetchedAt":2,"models":[{"id":"claude-a"},{"id":"claude-b"}]}'
    )
    expect(await stamp()).not.toBe(cached)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('rediscovers after editing the Claude --settings file in place and when it is missing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-external-settings-'))
  let persistence: ReturnType<typeof createAgentModelCatalogFilePersistence> | undefined
  try {
    const executable = join(root, process.platform === 'win32' ? 'claude.cmd' : 'claude')
    await writeFile(executable, '', { mode: 0o755 })
    const launchDirectory = join(root, 'workspace')
    await mkdir(launchDirectory)
    const settingsArgument = '{extra settings.json'
    const settings = join(launchDirectory, settingsArgument)
    await writeFile(settings, '{"model":"first"}')
    const probe = createClaudeModelCatalogProbe({
      resolveInheritedEnv: async () => ({ PATH: root }),
      resolveCommand: () => ({ command: executable, prefixArgs: [] }),
      resolveLaunchArgs: () => [`--settings=${settingsArgument}`],
      resolveAuthPolicy: () => ({ account: 'system' })
    })
    const home = agentSessionAccountHome({ accountHomeVariable: 'CLAUDE_CONFIG_DIR' }, root)
    let probeCount = 0
    const restart = async () => {
      await persistence?.close()
      persistence = createAgentModelCatalogFilePersistence(root)
      const store = new AgentModelCatalogStore()
      await store.attachPersistence(persistence)
      const resolved = await probe.resolve!(home, root, 'snapshot', undefined, launchDirectory)
      store.observeInputs('catalog', resolved.inputStamp)
      if (store.probeDue('catalog')) {
        await store.refresh('catalog', 'claude', async () => {
          probeCount += 1
          return {
            models: [{ id: 'fixture', label: 'Fixture', isDefault: true, efforts: [] }],
            complete: true,
            origin: 'probe'
          }
        })
      }
      await store.flushPersistence()
      return { stamp: resolved.inputStamp, identity: resolved.identity }
    }

    const saved = await restart()
    expect(await restart()).toEqual(saved)
    const beforeEdit = probeCount

    await writeFile(settings, '{"model":"second model"}')
    const edited = await restart()
    expect(edited.identity).toEqual(saved.identity)
    expect(probeCount - beforeEdit, 'same-path edit must launch a discovery probe').toBe(1)
    expect(edited.stamp).toBeUndefined()
    expect(await restart()).toEqual(edited)

    await rm(settings)
    expect((await restart()).stamp).toBeUndefined()
    expect((await restart()).stamp).toBeUndefined()
    expect(probeCount).toBe(6)
  } finally {
    await persistence?.close()
    await rm(root, { recursive: true, force: true })
  }
})

function controlReply(requestId: string, response: unknown): string {
  return `${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } })}\n`
}

function claudeReplies(
  models: readonly string[],
  options: {
    signedIn: boolean
    configuredModel?: string
    omitApplied?: boolean
    omitSignIn?: boolean
    omitAccount?: boolean
    settingsEnv?: Record<string, string>
  }
): string[] {
  const frames = [
    controlReply('orca-model-discovery', {
      models: models.map((value) => ({ value, displayName: value }))
    }),
    controlReply('orca-model-settings', {
      effective: { env: options.settingsEnv ?? {} },
      ...(options.omitApplied
        ? {}
        : { applied: options.configuredModel ? { model: options.configuredModel } : {} })
    })
  ]
  if (!options.omitSignIn) {
    frames.push(
      controlReply(
        'orca-signin-discovery',
        options.omitAccount
          ? {}
          : {
              account: {
                apiProvider: 'firstParty',
                tokenSource: options.signedIn ? 'oauth' : 'none'
              }
            }
      )
    )
  }
  return frames
}

async function createReplayHarness(
  runListing: NonNullable<Parameters<typeof createClaudeModelCatalogProbe>[0]['runListing']>,
  now: () => number,
  env: Record<string, string> = {}
) {
  const root = await mkdtemp(join(tmpdir(), 'orca-claude-catalog-replay-'))
  const executable = join(root, process.platform === 'win32' ? 'claude.cmd' : 'claude')
  await writeFile(executable, '', { mode: 0o755 })
  const accountDir = join(root, 'account')
  await mkdir(accountDir, { recursive: true })
  const home = agentSessionAccountHome({ accountHomeVariable: 'CLAUDE_CONFIG_DIR' }, accountDir)
  const store = new AgentModelCatalogStore({ now })
  const probe = createClaudeModelCatalogProbe({
    resolveInheritedEnv: async () => ({ PATH: root, ...env }),
    resolveCommand: () => ({ command: executable, prefixArgs: [] }),
    resolveAuthPolicy: () => ({ account: 'system' }),
    runListing
  })
  const runProbe = async () => {
    const resolved = await probe.resolve!(home, root, 'snapshot')
    return store.refresh('exact', 'claude', (_selected, owner, publish) =>
      resolved.run(owner.signal, owner, undefined, publish)
    )
  }
  const cleanup = () => rm(root, { recursive: true, force: true })
  return { store, runProbe, cleanup, executable, accountDir }
}

it.each(['separate', 'combined'] as const)(
  'replays Claude reply order (%s chunks): keeps full list when signed out, adds new models, and shrinks on signed-in check',
  async (chunking) => {
    let clock = 1_000_000
    let frames: string[] = []
    const observedAfterSettings: string[][] = []
    let inspectProgress = false
    const harness = await createReplayHarness(
      async (_launch, options) => {
        if (chunking === 'combined') {
          const payload = frames.join('')
          options.onOutput?.(payload)
          return payload
        }
        for (const [index, frame] of frames.entries()) {
          options.onOutput?.(frame)
          if (inspectProgress && index === 1) {
            observedAfterSettings.push(harness.store.get('exact')?.models.map((m) => m.id) ?? [])
          }
        }
        return frames.join('')
      },
      () => clock
    )

    try {
      frames = claudeReplies(['claude-opus-5-5', 'gateway-model'], {
        signedIn: true,
        configuredModel: 'gateway-model'
      })
      await harness.runProbe()
      expect(harness.store.get('exact')?.models.map((m) => m.id)).toEqual([
        'claude-opus-5-5',
        'gateway-model'
      ])

      clock += EXPIRING_AGENT_MODEL_LISTING_TTL_MS
      inspectProgress = true
      frames = claudeReplies(['claude-opus-5-5'], { signedIn: false })
      await harness.runProbe()
      expect(harness.store.get('exact')?.models.map((m) => m.id)).toEqual([
        'claude-opus-5-5',
        'gateway-model'
      ])
      expect(harness.store.get('exact')?.unavailable).toBe(true)
      expect(harness.store.get('exact')?.configured?.modelId).toBe('gateway-model')

      clock += AGENT_MODEL_CATALOG_FAILURE_TTL_MS
      frames = claudeReplies(['claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6'], {
        signedIn: false
      })
      await harness.runProbe()
      expect(
        harness.store.get('exact')?.models.map((m) => `${m.id}${m.isDefault ? '*' : ''}`)
      ).toEqual(['claude-opus-5-5', 'gateway-model*', 'claude-opus-5-6', 'claude-sonnet-5-6'])
      expect(harness.store.get('exact')?.unavailable).toBe(true)
      if (chunking === 'separate') {
        expect(observedAfterSettings).toEqual([
          ['claude-opus-5-5', 'gateway-model'],
          ['claude-opus-5-5', 'gateway-model']
        ])
      }

      clock += AGENT_MODEL_CATALOG_FAILURE_TTL_MS
      inspectProgress = false
      frames = claudeReplies(['claude-opus-5-6'], {
        signedIn: true,
        configuredModel: 'claude-opus-5-6'
      })
      await harness.runProbe()
      expect(
        harness.store.get('exact')?.models.map((m) => `${m.id}${m.isDefault ? '*' : ''}`)
      ).toEqual(['claude-opus-5-6*'])
      expect(harness.store.get('exact')?.unavailable).toBeUndefined()
      expect(harness.store.failure('exact')).toBeNull()
    } finally {
      await harness.cleanup()
    }
  }
)

it('keeps the full list when Claude exits midway after models and settings, then retries after 15 minutes', async () => {
  let clock = 1_000_000
  let mode: 'good' | 'exit-midway' | 'updated' = 'good'
  const harness = await createReplayHarness(
    async (_launch, options) => {
      if (mode === 'good') {
        const frames = claudeReplies(['claude-opus-5-5', 'gateway-model'], {
          signedIn: true,
          configuredModel: 'gateway-model'
        })
        for (const frame of frames) {
          options.onOutput?.(frame)
        }
        return frames.join('')
      }
      if (mode === 'exit-midway') {
        const frames = claudeReplies(['claude-opus-5-5'], { signedIn: false, omitSignIn: true })
        for (const frame of frames) {
          options.onOutput?.(frame)
        }
        throw new AgentModelCatalogProbeError('claude exited midway', 'exit')
      }
      const frames = claudeReplies(['claude-opus-5-5', 'claude-opus-5-6'], { signedIn: true })
      for (const frame of frames) {
        options.onOutput?.(frame)
      }
      return frames.join('')
    },
    () => clock
  )

  try {
    await harness.runProbe()
    clock += EXPIRING_AGENT_MODEL_LISTING_TTL_MS
    mode = 'exit-midway'
    await harness.runProbe()

    expect(harness.store.get('exact')?.models.map((m) => m.id)).toEqual([
      'claude-opus-5-5',
      'gateway-model'
    ])
    expect(harness.store.shouldRefresh('exact')).toBe(false)
    expect(harness.store.probeDue('exact')).toBe(false)

    clock += EXPIRING_AGENT_MODEL_LISTING_TTL_MS - 1
    expect(harness.store.shouldRefresh('exact')).toBe(false)
    clock += 1
    expect(harness.store.shouldRefresh('exact')).toBe(true)
    expect(harness.store.probeDue('exact')).toBe(true)

    mode = 'updated'
    await harness.runProbe()
    expect(harness.store.get('exact')?.models.map((m) => m.id)).toEqual([
      'claude-opus-5-5',
      'claude-opus-5-6'
    ])
  } finally {
    await harness.cleanup()
  }
})

it('retries a half-finished check after 15 minutes and a day later, including after a signed-out verdict', async () => {
  let clock = 1_000_000
  let frames: string[] = []
  const harness = await createReplayHarness(
    async (_launch, options) => {
      const payload = frames.join('')
      options.onOutput?.(payload)
      return payload
    },
    () => clock
  )

  try {
    frames = claudeReplies(['claude-opus-5-5', 'gateway-model'], { signedIn: true })
    await harness.runProbe()

    clock += EXPIRING_AGENT_MODEL_LISTING_TTL_MS
    frames = claudeReplies(['claude-opus-5-5'], { signedIn: false })
    await harness.runProbe()
    expect(harness.store.get('exact')?.unavailable).toBe(true)

    clock += AGENT_MODEL_CATALOG_FAILURE_TTL_MS
    expect(harness.store.probeDue('exact')).toBe(true)
    frames = claudeReplies(['claude-opus-5-5'], { signedIn: true, omitApplied: true })
    await harness.runProbe()

    expect(harness.store.get('exact')?.models.map((m) => m.id)).toEqual([
      'claude-opus-5-5',
      'gateway-model'
    ])
    expect(harness.store.get('exact')?.unavailable).toBe(true)
    expect(harness.store.shouldRefresh('exact')).toBe(false)
    expect(harness.store.probeDue('exact')).toBe(false)

    clock += 24 * 60 * 60_000
    expect(harness.store.shouldRefresh('exact')).toBe(true)
    expect(harness.store.probeDue('exact')).toBe(true)

    frames = claudeReplies(['claude-opus-5-5', 'claude-opus-5-6'], { signedIn: true })
    await harness.runProbe()
    expect(harness.store.get('exact')?.models.map((m) => m.id)).toEqual([
      'claude-opus-5-5',
      'claude-opus-5-6'
    ])
    expect(harness.store.get('exact')?.unavailable).toBeUndefined()
  } finally {
    await harness.cleanup()
  }
})

/** Every way to cut the replies between lines, plus one character at a time. */
function everyChunking(frames: readonly string[]): string[][] {
  const cuts = Array.from({ length: 2 ** (frames.length - 1) }, (_, mask) =>
    frames.reduce<string[]>((chunks, frame, index) => {
      if (index > 0 && !(mask & (1 << (index - 1)))) {
        chunks[chunks.length - 1] += frame
      } else {
        chunks.push(frame)
      }
      return chunks
    }, [])
  )
  return [...cuts, Array.from(frames.join(''))]
}

const REPLY_ORDERS = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0]
]

it.each([
  {
    reply: 'signed out',
    options: { signedIn: false },
    listed: ['claude-opus-5-5', 'gateway-model*', 'claude-opus-5-6']
  },
  {
    reply: 'without an account',
    options: { signedIn: true, omitAccount: true },
    listed: ['claude-opus-5-5', 'gateway-model*']
  }
])(
  'never loses a signed-in model to a reply $reply, in every order and chunking',
  async ({ options, listed }) => {
    for (const order of REPLY_ORDERS) {
      const replies = claudeReplies(['claude-opus-5-5', 'claude-opus-5-6'], options)
      for (const chunks of everyChunking(order.map((index) => replies[index]))) {
        let clock = 1_000_000
        let output = claudeReplies(['claude-opus-5-5', 'gateway-model'], {
          signedIn: true,
          configuredModel: 'gateway-model'
        })
        const lost: string[] = []
        const harness = await createReplayHarness(
          async (_launch, { onOutput }) => {
            for (const chunk of output) {
              onOutput?.(chunk)
              const held = harness.store.get('exact')
              if (
                held?.discovered?.complete &&
                !held.models.some((m) => m.id === 'gateway-model')
              ) {
                lost.push(chunk)
              }
            }
            return output.join('')
          },
          () => clock
        )
        try {
          await harness.runProbe()
          clock += EXPIRING_AGENT_MODEL_LISTING_TTL_MS
          output = chunks
          await harness.runProbe()
          const entry = harness.store.get('exact')!
          expect(lost).toEqual([])
          expect(entry.models.map((m) => `${m.id}${m.isDefault ? '*' : ''}`)).toEqual(listed)
          expect(entry.verifiedAt).toBeUndefined()
        } finally {
          await harness.cleanup()
        }
      }
    }
  }
)

const PROGRAM_BYTES = 1024 * 1024 + 1

it.each([
  { change: 'nothing', kept: true },
  { change: 'the date of a wrapper', kept: true },
  { change: 'a Claude update at the same path', kept: true },
  { change: 'a missing gateway variable', kept: true },
  { change: 'the gateway in a wrapper at the same path', kept: false },
  { change: 'the gateway in settings', kept: false },
  { change: 'the signed-in account', kept: false }
])('signed out after $change, keeps earlier signed-in models: $kept', async ({ change, kept }) => {
  let clock = 1_000_000
  let frames = claudeReplies(['claude-opus-5-5', 'gateway-model'], {
    signedIn: true,
    settingsEnv: {
      UNRELATED: '1',
      ...(change === 'the gateway in settings' ? { ANTHROPIC_BASE_URL: 'http://a.test' } : {})
    }
  })
  const env: Record<string, string> = { ANTHROPIC_AUTH_TOKEN: 'token' }
  const harness = await createReplayHarness(
    async () => frames.join(''),
    () => clock,
    env
  )
  const login = (emailAddress: string) =>
    writeFile(
      join(harness.accountDir, '.claude.json'),
      JSON.stringify({ oauthAccount: { emailAddress, organizationUuid: 'org' } })
    )
  try {
    await login('a@example.test')
    await writeFile(
      harness.executable,
      change === 'a Claude update at the same path'
        ? 'a'.repeat(PROGRAM_BYTES)
        : 'export ANTHROPIC_BASE_URL=http://a.test'
    )
    await harness.runProbe()

    clock += EXPIRING_AGENT_MODEL_LISTING_TTL_MS
    frames = claudeReplies(['claude-opus-5-6'], {
      signedIn: false,
      settingsEnv: { UNRELATED: '2' }
    })
    if (change === 'the date of a wrapper') {
      await utimes(harness.executable, 1, 1)
    } else if (change === 'a Claude update at the same path') {
      await writeFile(harness.executable, 'b'.repeat(PROGRAM_BYTES + 1))
    } else if (change === 'a missing gateway variable') {
      delete env.ANTHROPIC_AUTH_TOKEN
    } else if (change === 'the gateway in a wrapper at the same path') {
      await writeFile(harness.executable, 'export ANTHROPIC_BASE_URL=http://b.test')
    } else if (change === 'the signed-in account') {
      await login('b@example.test')
    }
    await harness.runProbe()
    expect(harness.store.get('exact')?.models.map((m) => m.id)).toEqual([
      ...(kept ? ['claude-opus-5-5', 'gateway-model'] : []),
      'claude-opus-5-6'
    ])
  } finally {
    await harness.cleanup()
  }
})
