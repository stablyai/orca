import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { DSH_LAUNCH_SPEC } from '../../dsh/dsh-acp-launch-spec'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { resolveAcpLaunchUserOverrides } from '../launch/acp-launch-invocation'
import { AcpAuthRequiredError } from '../transport/acp-errors'
import { completeAcpHandshakeLink } from './acp-resume-cursor-sync'
import { AcpStructuredOptions } from './acp-structured-options'

// `agy acp` 1.5.25's own shape: `session/new` opens on its built-in default whatever host
// settings.json names, and a model switch keeps the level when the new model offers it.
const LEVELS: Record<string, string[]> = {
  'gemini-3.1-pro': ['low', 'high'],
  'gemini-4-carbon': ['low', 'medium', 'high'],
  'gemini-4-neon': ['low', 'medium', 'high', 'xhigh']
}
const LABELS: Record<string, string> = {
  'gemini-3.1-pro': 'Gemini 3.1 Pro',
  'gemini-4-carbon': 'Gemini 4 Carbon',
  'gemini-4-neon': 'Gemini 4 Neon'
}
const LEVEL_LABELS: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh'
}
const AVAILABLE = Object.entries(LEVELS).flatMap(([family, levels]) =>
  levels.map((level) => ({
    modelId: `${family}-${level}`,
    name: `${LABELS[family]} (${LEVEL_LABELS[level]})`
  }))
)

function agyConfig(model: string, level: string): SessionConfigOption[] {
  return [
    {
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select',
      currentValue: model,
      options: Object.keys(LEVELS).map((value) => ({ value, name: value }))
    },
    {
      id: 'thought_level',
      category: 'thought_level',
      name: 'Thinking Level',
      type: 'select',
      currentValue: level,
      options: LEVELS[model].map((value) => ({ value, name: value }))
    }
  ]
}

async function startNewAgyChat(input: {
  configured?: string
  host?: {
    spec: AcpLaunchSpec
    home: string
    antigravityChatAuth?: AntigravityChatAuthConfig
  }
  initial?: { model: string; level: string }
  intendedOptions?: { model?: string; effort?: string }
  acquireOptions?: { model?: string; effort?: string }
  replacing?: string
  allowUserOverrides?: boolean
  failConfigWrite?: Error
}) {
  const initialModel = input.initial?.model ?? 'gemini-3.1-pro'
  const initialLevel = input.initial?.level ?? 'low'
  const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
  const response = {
    sessionId: 'native-1',
    models: { currentModelId: `${initialModel}-${initialLevel}`, availableModels: AVAILABLE },
    configOptions: agyConfig(initialModel, initialLevel)
  }
  options.adoptSession(response, 'new')
  const state = { model: initialModel, level: initialLevel }
  const writes: string[] = []
  const connection = {
    exited: false,
    closed: false,
    setModel: async () => ({}),
    setConfigOption: async (configId: string, value: string) => {
      writes.push(`${configId}=${value}`)
      if (input.failConfigWrite) {
        throw input.failConfigWrite
      }
      if (configId === 'model') {
        state.model = value
        state.level = LEVELS[value].includes(state.level) ? state.level : LEVELS[value][0]
      } else {
        state.level = value
      }
      return { configOptions: agyConfig(state.model, state.level) }
    }
  }
  const { resumeCursor } = await completeAcpHandshakeLink(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the link reads only these launch members.
      launch: {
        spec: input.host?.spec ?? {
          ...ANTIGRAVITY_LAUNCH_SPEC,
          configuredModel: async () => input.configured
        },
        env: input.host ? { HOME: input.host.home, USERPROFILE: input.host.home } : {},
        cwd: '/tmp',
        ...(input.host?.antigravityChatAuth
          ? { antigravityChatAuth: input.host.antigravityChatAuth }
          : {}),
        ...(input.intendedOptions ? { intendedOptions: input.intendedOptions } : {}),
        ...(input.allowUserOverrides === false ? { allowUserOverrides: false } : {}),
        ...(input.replacing
          ? { resume: { key: 'old', sessionId: 'native-0', cursor: '{"v":1,"auth":"agy"}' } }
          : {})
      } as unknown as Parameters<typeof completeAcpHandshakeLink>[0]['launch'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option writes use only these members.
      connection: connection as unknown as Parameters<
        typeof completeAcpHandshakeLink
      >[0]['connection'],
      options,
      acquire: { fence: 1, ...(input.acquireOptions ? { options: input.acquireOptions } : {}) },
      deps: {},
      signal: new AbortController().signal
    },
    { kind: 'new', sessionId: 'native-1', response },
    input.replacing ? { replaces: { key: 'old', reason: input.replacing, replacedAt: 0 } } : null
  )
  return { writes, options, resumeCursor }
}

describe('a new Antigravity chat and the model in agy settings.json', () => {
  it('runs an unpicked chat on the configured model and level, learned as the default and recorded for resume', async () => {
    const { writes, options, resumeCursor } = await startNewAgyChat({
      configured: 'Gemini 4 Carbon (High)'
    })

    expect(writes).toEqual(['model=gemini-4-carbon', 'thought_level=high'])
    expect(options.configuredDefault()).toMatchObject({
      modelId: 'gemini-4-carbon',
      effort: 'high'
    })
    expect(JSON.parse(resumeCursor ?? '{}').model).toBe('gemini-4-carbon-high')
  })

  it("leaves a chat's own model pick alone", async () => {
    const { writes } = await startNewAgyChat({
      configured: 'Gemini 4 Carbon (High)',
      intendedOptions: { model: 'gemini-3.1-pro' }
    })
    const explicitEffort = await startNewAgyChat({
      configured: 'Gemini 4 Neon (XHigh)',
      initial: { model: 'gemini-4-neon', level: 'high' },
      intendedOptions: { model: 'gemini-4-neon', effort: 'low' }
    })
    const leveledModel = await startNewAgyChat({
      configured: 'Gemini 4 Neon (XHigh)',
      initial: { model: 'gemini-4-neon', level: 'high' },
      intendedOptions: { model: 'gemini-4-neon-medium' }
    })

    expect(writes).toEqual([])
    expect(explicitEffort.writes).toEqual([])
    expect(leveledModel.writes).toEqual([])
  })

  it('applies the configured effort when a new chat names the configured model without picking an effort', async () => {
    const onSameInitialModel = await startNewAgyChat({
      configured: 'Gemini 4 Neon (XHigh)',
      initial: { model: 'gemini-4-neon', level: 'high' },
      intendedOptions: { model: 'gemini-4-neon' }
    })
    expect(onSameInitialModel.writes).toEqual(['thought_level=xhigh'])
    expect(onSameInitialModel.options.configuredDefault()).toMatchObject({
      modelId: 'gemini-4-neon',
      effort: 'xhigh'
    })
    expect(JSON.parse(onSameInitialModel.resumeCursor ?? '{}').model).toBe('gemini-4-neon-xhigh')

    const onOtherInitialModel = await startNewAgyChat({
      configured: 'gemini-4-neon-xhigh',
      acquireOptions: { model: 'gemini-4-neon' }
    })
    expect(onOtherInitialModel.writes).toEqual(['model=gemini-4-neon', 'thought_level=xhigh'])
    expect(JSON.parse(onOtherInitialModel.resumeCursor ?? '{}').model).toBe('gemini-4-neon-xhigh')
  })

  it('moves an effort-only chat to the configured model and level, so the learned default is the configured one', async () => {
    const { writes, options } = await startNewAgyChat({
      configured: 'gemini-4-carbon-high',
      intendedOptions: { effort: 'medium' }
    })

    expect(writes).toEqual(['model=gemini-4-carbon', 'thought_level=high'])
    expect(options.configuredDefault()).toMatchObject({
      modelId: 'gemini-4-carbon',
      effort: 'high'
    })
  })

  it('keeps an unpicked chat on the configured model when an MCP change replaces its session', async () => {
    const { writes, resumeCursor } = await startNewAgyChat({
      configured: 'Gemini 4 Carbon (High)',
      replacing: 'mcp-servers-changed'
    })

    expect(writes).toEqual(['model=gemini-4-carbon', 'thought_level=high'])
    expect(JSON.parse(resumeCursor ?? '{}').model).toBe('gemini-4-carbon-high')
  })

  it('reads the host settings.json for personal and Enterprise Google sign-in, not API-key or Agent Platform', async () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-agy-configured-model-'))
    try {
      mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
      writeFileSync(
        join(home, '.gemini', 'antigravity-cli', 'settings.json'),
        '{"model":"Gemini 4 Carbon (High)"}'
      )
      const orcaHome = ANTIGRAVITY_LAUNCH_SPEC.hostBackend.specFor({
        variable: 'GEMINI_HOME',
        path: join(home, 'antigravity-agy-chat')
      })!

      const host = await startNewAgyChat({
        host: {
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          home,
          antigravityChatAuth: { method: 'oauth-personal' }
        }
      })
      const enterprise = await startNewAgyChat({
        host: {
          spec: orcaHome,
          home,
          antigravityChatAuth: {
            method: 'oauth-business',
            gcpProject: 'enterprise-proj',
            gcpLocation: 'us-central1'
          }
        }
      })
      const keyed = await startNewAgyChat({
        host: { spec: orcaHome, home, antigravityChatAuth: { method: 'gemini-api-key' } }
      })
      const agentPlatform = await startNewAgyChat({
        host: {
          spec: orcaHome,
          home,
          antigravityChatAuth: {
            method: 'agent-platform',
            gcpProject: 'enterprise-proj',
            gcpLocation: 'us-central1'
          }
        }
      })
      const hostKeyOverride = await startNewAgyChat({
        host: {
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          home,
          antigravityChatAuth: { method: 'gemini-api-key' }
        }
      })

      expect(host.writes).toEqual(['model=gemini-4-carbon', 'thought_level=high'])
      expect(enterprise.writes).toEqual(['model=gemini-4-carbon', 'thought_level=high'])
      expect(JSON.parse(enterprise.resumeCursor ?? '{}').model).toBe('gemini-4-carbon-high')
      expect(keyed.writes).toEqual([])
      expect(JSON.parse(keyed.resumeCursor ?? '{}').model).toBe('gemini-3.1-pro-low')
      expect(agentPlatform.writes).toEqual([])
      expect(hostKeyOverride.writes).toEqual([])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('writes nothing for a model the session does not list', async () => {
    const { writes, resumeCursor } = await startNewAgyChat({ configured: 'Gemini 9 Unknown' })

    expect(writes).toEqual([])
    expect(JSON.parse(resumeCursor ?? '{}').model).toBe('gemini-3.1-pro-low')
  })

  it('rethrows auth failures from the configured-model write instead of swallowing them', async () => {
    await expect(
      startNewAgyChat({
        configured: 'Gemini 4 Carbon (High)',
        failConfigWrite: new AcpAuthRequiredError('Authentication required')
      })
    ).rejects.toBeInstanceOf(AcpAuthRequiredError)
  })

  it('does not inherit the host settings.json model on read-only or tool-free launches', async () => {
    const readOnly = await resolveAcpLaunchUserOverrides(
      { spec: ANTIGRAVITY_LAUNCH_SPEC, env: {} },
      {
        permissionMode: 'own',
        readOnly: 'look-around',
        toolFree: false,
        record: { launchArgs: [] }
      }
    )
    const toolFree = await resolveAcpLaunchUserOverrides(
      { spec: ANTIGRAVITY_LAUNCH_SPEC, env: {} },
      { permissionMode: 'own', readOnly: null, toolFree: true, record: { launchArgs: [] } }
    )
    expect(readOnly.allowUserOverrides).toBe(false)
    expect(toolFree.allowUserOverrides).toBe(false)

    const { writes, resumeCursor } = await startNewAgyChat({
      configured: 'Gemini 4 Carbon (High)',
      allowUserOverrides: readOnly.allowUserOverrides
    })
    expect(writes).toEqual([])
    expect(JSON.parse(resumeCursor ?? '{}').model).toBe('gemini-3.1-pro-low')
  })
})

describe('a new DSH chat and the model in DSH Desktop config', () => {
  it('applies a DSH Desktop default when session/new lists models only through config options', async () => {
    const officialFlash = '["deepseek-official","deepseek-v4-flash"]'
    const accountFlash = '["deepseek-account","deepseek-flash"]'
    const home = mkdtempSync(join(tmpdir(), 'orca-dsh-configured-model-'))
    const dshConfig = (currentValue: string): SessionConfigOption[] => [
      {
        id: 'model',
        category: 'model',
        name: 'Model',
        type: 'select',
        currentValue,
        options: [
          { value: officialFlash, name: 'deepseek-v4-flash' },
          { value: accountFlash, name: 'DeepSeek-V4.1-Flash' }
        ]
      }
    ]
    const startDsh = async (opts: {
      emptyAvailableModels?: boolean
      intendedOptions?: { model?: string }
    }) => {
      const options = new AcpStructuredOptions(DSH_LAUNCH_SPEC.dialect)
      const response = {
        sessionId: 'dsh-1',
        ...(opts.emptyAvailableModels
          ? { models: { currentModelId: officialFlash, availableModels: [] } }
          : {}),
        configOptions: dshConfig(officialFlash)
      }
      options.adoptSession(response, 'new')
      const writes: string[] = []
      const connection = {
        exited: false,
        closed: false,
        setModel: async () => ({}),
        setConfigOption: async (configId: string, value: string) => {
          writes.push(`${configId}=${value}`)
          return { configOptions: dshConfig(value) }
        }
      }
      await completeAcpHandshakeLink(
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the link reads only these launch members.
          launch: {
            spec: DSH_LAUNCH_SPEC,
            env: { DSH_HOME: home },
            cwd: '/tmp',
            ...(opts.intendedOptions ? { intendedOptions: opts.intendedOptions } : {})
          } as unknown as Parameters<typeof completeAcpHandshakeLink>[0]['launch'],
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option writes use only these members.
          connection: connection as unknown as Parameters<
            typeof completeAcpHandshakeLink
          >[0]['connection'],
          options,
          acquire: { fence: 1 },
          deps: {},
          signal: new AbortController().signal
        },
        { kind: 'new', sessionId: 'dsh-1', response },
        null
      )
      return { writes, options }
    }

    try {
      mkdirSync(join(home, 'profiles', 'desktop'), { recursive: true })
      writeFileSync(
        join(home, 'profiles', 'desktop', 'cordis.patch.yml'),
        '- id: agent-default-model\n  config:\n    provider: deepseek-account\n    model: deepseek-flash\n'
      )

      const unpicked = await startDsh({})
      expect(unpicked.writes).toEqual([`model=${accountFlash}`])
      expect(unpicked.options.configuredDefault()).toMatchObject({ modelId: accountFlash })

      const emptyAvailable = await startDsh({ emptyAvailableModels: true })
      expect(emptyAvailable.writes).toEqual([`model=${accountFlash}`])

      const picked = await startDsh({ intendedOptions: { model: officialFlash } })
      expect(picked.writes).toEqual([])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
