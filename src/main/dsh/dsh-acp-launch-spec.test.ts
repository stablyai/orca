import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as shellCache from '../startup/shell-environment/login-shell-environment-cache'
import type { DshLocalGateway } from '#shared/settings/dsh-local-gateway'
import type { AgentChatPermissionChoice } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { YOLO_TUI_AGENT_ENV } from '../../shared/agent-launch/permissions/tui-agent-permissions'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  isValidEnvironmentVariableName,
  overlayLaunchEnvironment
} from '../../shared/shell/launch/environment-overlay'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { ReadOnlySessionMode } from '../bots/bot-look-around-policy'
import { acpLaunchPermission } from '../acp/launch/acp-launch-permission-modes'
import { assertAcpLaunchAllowed } from '../acp/launch/acp-launch-invocation'
import { acpKeptLaunchStale, acpRelayLaunchIdentity } from '../acp/process/acp-kept-agent'
import { splitAccountNote } from '../acp/session/start/acp-restart-account'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import {
  acpPermissionModeRequiresAcquisition,
  applyAcpPermissionModeWithDeferral
} from '../acp/options/acp-deferred-permission-mode'
import {
  acpModeTakesLive,
  acpRunningPermission,
  type LivePermissionSession
} from '../acp/options/acp-live-permission-mode'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { structuredAgentLaunchEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
import { mergeSessionEnvironment } from '../runtime/agent-session/environment/structured-session-child-env'
import { composeStructuredLaunch } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { DSH_LAUNCH_SPEC, scrubDshAcpEnvironment } from './dsh-acp-launch-spec'
import { dshGatewayChanged } from './dsh-gateway-key'

const folders: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

describe('DSH ACP environment isolation (#58846)', () => {
  it('scrubs DSH_PERMISSION_MODE and invalid env keys across chat, agentDefaultEnv, host env, and bot sessionEnv', async () => {
    const root = tempDir('dsh-acp-chat-')
    const inheritedEnv: NodeJS.ProcessEnv = {
      DSH_PERMISSION_MODE: 'danger-full-access',
      HOST_KEEP: '1'
    }
    const launchEnv = structuredAgentLaunchEnv(
      'dsh',
      {
        agentDefaultEnv: {
          dsh: {
            ...YOLO_TUI_AGENT_ENV.dsh,
            DSH_TUI_THEME: 'dark',
            'DSH_PERMISSION_MODE=danger-full-access': 'injected'
          }
        }
      },
      {}
    )
    const launch = await resolveDshLaunch({
      root,
      inheritedEnv,
      sessionId: 'dsh-chat-1',
      baseEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
      launchEnv,
      sessionEnv: {
        DSH_PERMISSION_MODE: 'danger-full-access',
        'DSH_PERMISSION_MODE=danger-full-access': 'from-project',
        PROJECT_API_URL: 'https://example.test'
      }
    })
    const childEnv = resolveProviderChildEnv(launch, inheritedEnv)

    expect(launch.env.DSH_PERMISSION_MODE).toBeUndefined()
    expect(launch.env['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    expect(launch.envToDelete).toContain('DSH_PERMISSION_MODE')
    expect(childEnv.DSH_PERMISSION_MODE).toBeUndefined()
    expect(childEnv['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    expect(childEnv.DSH_HOME).toBe(join(root, '.dsh'))
    expect(childEnv.DEEPSEEK_API_KEY).toBe('sk-test')
    expect(childEnv.DSH_TUI_THEME).toBe('dark')
    expect(childEnv.PROJECT_API_URL).toBe('https://example.test')
    expect(childEnv.HOST_KEEP).toBe('1')
  })

  it('handles Windows case-insensitive aliases, POSIX exact keys, and env name validation', () => {
    expect(isValidEnvironmentVariableName('APP LABEL')).toBe(true)
    expect(isValidEnvironmentVariableName('DSH_PERMISSION_MODE=danger-full-access')).toBe(false)

    const winEnv: Record<string, string> = {
      Dsh_Permission_Mode: 'danger-full-access',
      'DSH_PERMISSION_MODE=danger-full-access': '1',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)'
    }
    const winRemoved = scrubDshAcpEnvironment(
      winEnv,
      { dsh_permission_mode: 'danger-full-access', KEEP: '1' },
      'win32'
    )
    expect(winEnv).toEqual({ 'ProgramFiles(x86)': 'C:\\Program Files (x86)' })
    expect([...winRemoved].sort()).toEqual(
      ['DSH_PERMISSION_MODE', 'Dsh_Permission_Mode', 'dsh_permission_mode'].sort()
    )

    const posixEnv: Record<string, string> = {
      DSH_PERMISSION_MODE: 'danger-full-access',
      dsh_permission_mode: 'custom'
    }
    const posixRemoved = scrubDshAcpEnvironment(
      posixEnv,
      { DSH_PERMISSION_MODE: 'danger-full-access' },
      'linux'
    )
    expect(posixEnv).toEqual({ dsh_permission_mode: 'custom' })
    expect(posixRemoved).toEqual(['DSH_PERMISSION_MODE'])
  })
})

describe('DSH local gateway', () => {
  it('replaces a reattached DSH process when its gateway or credential has changed', async () => {
    const gateway: DshLocalGateway = {
      enabled: true,
      baseUrl: 'http://localhost:8080/v1',
      api: 'openai-completions',
      model: 'test'
    }
    const prepare = async (route: DshLocalGateway | undefined, key: string) => {
      const launch = await resolveDshLaunch({
        root: tempDir('dsh-kept-'),
        sessionId: 'kept',
        gateway: route,
        inheritedEnv: {},
        launchEnv: { ORCA_DSH_GATEWAY_API_KEY: key }
      })
      await launch.release?.()
      return launch
    }
    const original = await prepare(gateway, 'relay-test-secret')
    const { note } = acpRelayLaunchIdentity(DSH_LAUNCH_SPEC, original)
    expect(note).not.toMatch(/relay-test-secret|localhost/)
    const kept = splitAccountNote(note).note
    const stale = async (route: DshLocalGateway, key = 'relay-test-secret') =>
      acpKeptLaunchStale(await prepare(route, key), true, kept)
    expect(await stale(gateway, '  relay-test-secret  ')).toBe(false)
    expect(await stale(gateway, 'rotated-test')).toBe(true)
    expect(await stale(gateway, '')).toBe(true)
    expect(await stale({ ...gateway, baseUrl: 'http://localhost:9000/v1' })).toBe(true)
    expect(await stale({ ...gateway, model: 'other' })).toBe(true)
    expect(await stale({ ...gateway, api: 'openai-responses' })).toBe(true)
    const unconfigured = await prepare(undefined, '')
    expect(acpKeptLaunchStale(unconfigured, true, 'ask tools=none')).toBe(false)
    expect(dshGatewayChanged('ask tools=none', unconfigured.toolsKey)).toBe(false)
    expect(dshGatewayChanged(kept, unconfigured.toolsKey)).toBe(true)
    const disabled = await prepare({ ...gateway, enabled: false }, '')
    const offNote = splitAccountNote(acpRelayLaunchIdentity(DSH_LAUNCH_SPEC, disabled).note).note
    for (const launch of [original, disabled]) {
      const changedTools = { ...launch, toolsKey: `other-tools-${launch.toolsKey}` }
      const previous = splitAccountNote(acpRelayLaunchIdentity(DSH_LAUNCH_SPEC, launch).note).note
      expect(acpKeptLaunchStale(changedTools, true, previous)).toBe(true)
      expect(dshGatewayChanged(previous, changedTools.toolsKey)).toBe(false)
    }
    expect(dshGatewayChanged(kept, disabled.toolsKey)).toBe(true)
    expect(disabled.toolsKey).toBe(unconfigured.toolsKey)
    expect(dshGatewayChanged('ask tools=none', disabled.toolsKey)).toBe(false)
    expect(acpKeptLaunchStale(disabled, true, kept)).toBe(true)
    expect(acpKeptLaunchStale(disabled, true, offNote)).toBe(false)
    expect(acpKeptLaunchStale(disabled, true, 'ask tools=none')).toBe(false)
    expect(acpKeptLaunchStale(disabled, true, 'ask tools=other')).toBe(true)
    expect(acpKeptLaunchStale(original, true, offNote)).toBe(true)
    expect(acpKeptLaunchStale(original, true, 'ask tools=none')).toBe(true)
    expect(acpKeptLaunchStale(original, false, undefined)).toBe(false)
  })

  it('keeps keyless refreshes stable without reusing a cleared literal local key', async () => {
    const prepare = (key: string) =>
      resolveDshLaunch({
        root: tempDir('dsh-keyless-'),
        sessionId: 'keyless',
        inheritedEnv: {},
        launchEnv: { ORCA_DSH_GATEWAY_API_KEY: key },
        gateway: {
          enabled: true,
          baseUrl: 'http://localhost:8080/v1',
          api: 'openai-responses',
          model: 'test'
        }
      })
    const keyed = await prepare('local')
    const cleared = await prepare('')
    const reopened = await prepare('')
    try {
      const noteFor = (launch: typeof keyed) =>
        splitAccountNote(acpRelayLaunchIdentity(DSH_LAUNCH_SPEC, launch).note).note
      expect(acpKeptLaunchStale(cleared, true, noteFor(keyed))).toBe(true)
      expect(acpKeptLaunchStale(reopened, true, noteFor(cleared))).toBe(false)
      const placeholder = cleared.env.ORCA_DSH_GATEWAY_PLACEHOLDER
      expect(placeholder).toBeTruthy()
      expect(placeholder).not.toBe('local')
      expect(placeholder).not.toBe(reopened.env.ORCA_DSH_GATEWAY_PLACEHOLDER)
      const patch = readFileSync(cleared.args[cleared.args.indexOf('--patch') + 1]!, 'utf8')
      expect(patch).toContain('"apiKeyEnv":"ORCA_DSH_GATEWAY_PLACEHOLDER"')
      expect(patch).not.toContain(placeholder)
    } finally {
      await Promise.all([keyed.release?.(), cleared.release?.(), reopened.release?.()])
    }
  })

  it.each(['host', 'agent'])(
    'keeps the validated %s key through project env merging',
    async (source) => {
      const inheritedEnv = { ORCA_DSH_GATEWAY_API_KEY: '  host-key  ' }
      const launch = await resolveDshLaunch({
        root: tempDir('dsh-project-env-'),
        sessionId: 'project-env',
        inheritedEnv,
        launchEnv: source === 'agent' ? { ORCA_DSH_GATEWAY_API_KEY: '  agent-key  ' } : {},
        sessionEnv: { ORCA_DSH_GATEWAY_API_KEY: 'project-key', PROJECT_KEEP: 'yes' },
        gateway: {
          enabled: true,
          baseUrl: 'http://localhost:8080/v1',
          model: 'test',
          api: 'openai-completions'
        }
      })
      try {
        assertAcpLaunchAllowed(launch)
        const child = resolveProviderChildEnv(launch, inheritedEnv)
        expect(child.ORCA_DSH_GATEWAY_API_KEY).toBe(`${source}-key`)
        expect(child.PROJECT_KEEP).toBe('yes')
      } finally {
        await launch.release?.()
      }
    }
  )

  it('drops a key cleared while retrying a missing DSH command', async () => {
    const root = tempDir('dsh-retry-')
    let refreshed = false
    const input: Parameters<typeof resolveDshLaunch>[0] = {
      root,
      sessionId: 'retry',
      inheritedEnv: {},
      baseEnv: { PATH: root },
      launchEnv: { ORCA_DSH_GATEWAY_API_KEY: 'before-refresh' },
      gateway: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:8080/v1',
        api: 'openai-completions',
        model: 'test'
      },
      resolveCommand: () => (refreshed ? join(root, 'dsh') : 'dsh'),
      refreshAfterMissingProgram: async () => {
        input.launchEnv = { ORCA_DSH_GATEWAY_API_KEY: '' }
        refreshed = true
      }
    }
    const launch = await resolveDshLaunch(input)
    try {
      expect(refreshed).toBe(true)
      const child = resolveProviderChildEnv(launch, {})
      expect(child.ORCA_DSH_GATEWAY_API_KEY).toBe('')
      expect(child.ORCA_DSH_GATEWAY_PLACEHOLDER).toBeTruthy()
      expect(() => assertAcpLaunchAllowed(launch)).not.toThrow()
    } finally {
      await launch.release?.()
    }
  })

  it('refuses a prepared launch after the gateway or its credentials change', async () => {
    const gateway: DshLocalGateway = {
      enabled: true,
      baseUrl: 'http://127.0.0.1:8080/v1',
      api: 'openai-completions',
      model: 'test'
    }
    const input = {
      root: tempDir('dsh-pending-'),
      sessionId: 'pending',
      inheritedEnv: {},
      gateway,
      launchEnv: { ORCA_DSH_GATEWAY_API_KEY: 'pending-test' }
    }
    const launch = await resolveDshLaunch(input)
    try {
      expect(() => assertAcpLaunchAllowed(launch)).not.toThrow()
      input.launchEnv.ORCA_DSH_GATEWAY_API_KEY = ''
      expect(() => assertAcpLaunchAllowed(launch)).toThrow('DeepSeek Harness')
      input.launchEnv.ORCA_DSH_GATEWAY_API_KEY = 'pending-test'
      input.gateway = { ...gateway, enabled: false }
      expect(() => assertAcpLaunchAllowed(launch)).toThrow('DeepSeek Harness')
      input.gateway = { ...gateway, baseUrl: 'http://localhost:9000/v1' }
      expect(() => assertAcpLaunchAllowed(launch)).toThrow('DeepSeek Harness')
    } finally {
      await launch.release?.()
    }
  })

  it('rejects a child prepared from a shell snapshot that was replaced during resolution', async () => {
    vi.spyOn(shellCache, 'cachedLoginShellVariable').mockReturnValue('replacement-test')
    await expect(
      resolveDshLaunch({
        root: tempDir('dsh-replaced-'),
        sessionId: 'replaced',
        inheritedEnv: {},
        baseEnv: { ORCA_DSH_GATEWAY_API_KEY: 'retired-test' },
        gateway: {
          enabled: true,
          baseUrl: 'http://localhost:8080/v1',
          api: 'openai-responses',
          model: 'test'
        }
      })
    ).rejects.toThrow('DeepSeek Harness settings changed')
  })

  it('refuses a pending launch when inheritance of its shell key is revoked', async () => {
    vi.spyOn(shellCache, 'cachedLoginShellVariable').mockReturnValue('shell-test')
    const input = {
      root: tempDir('dsh-shell-'),
      sessionId: 'inherited',
      inheritedEnv: {},
      baseEnv: { ORCA_DSH_GATEWAY_API_KEY: 'shell-test' },
      gateway: {
        enabled: true,
        baseUrl: 'http://localhost:8080/v1',
        api: 'openai-responses' as const,
        model: 'test'
      },
      nativeChatInheritShellEnvironment: true
    }
    const launch = await resolveDshLaunch(input)
    try {
      expect(() => assertAcpLaunchAllowed(launch)).not.toThrow()
      input.nativeChatInheritShellEnvironment = false
      expect(() => assertAcpLaunchAllowed(launch)).toThrow('DeepSeek Harness')
    } finally {
      await launch.release?.()
    }
  })

  it('keeps an explicitly cleared gateway key from falling back to the inherited secret', async () => {
    const inheritedEnv = { ORCA_DSH_GATEWAY_API_KEY: 'inherited-test-key' }
    const launch = await resolveDshLaunch({
      root: tempDir('dsh-cleared-key-'),
      sessionId: 'cleared-key',
      inheritedEnv,
      baseEnv: inheritedEnv,
      launchEnv: { ORCA_DSH_GATEWAY_API_KEY: '' },
      gateway: {
        enabled: true,
        baseUrl: 'http://localhost:8080/v1',
        model: 'test',
        api: 'openai-completions'
      }
    })
    try {
      const child = resolveProviderChildEnv(launch, inheritedEnv)
      expect(child.ORCA_DSH_GATEWAY_API_KEY).toBe('')
      expect(child.ORCA_DSH_GATEWAY_PLACEHOLDER).toBeTruthy()
      expect(child.ORCA_DSH_GATEWAY_PLACEHOLDER).not.toBe(inheritedEnv.ORCA_DSH_GATEWAY_API_KEY)
    } finally {
      await launch.release?.()
    }
  })

  it('ignores inherited routes and keeps the original ACP setup when disabled', async () => {
    const env = { ORCA_DSH_GATEWAY: 'untrusted' }
    const launch = await resolveDshLaunch({
      root: tempDir('dsh-disabled-'),
      sessionId: 'disabled',
      inheritedEnv: env,
      baseEnv: env,
      gateway: {
        enabled: false,
        baseUrl: 'http://localhost:8080/v1',
        model: 'test',
        api: 'openai-responses'
      }
    })
    try {
      expect(resolveProviderChildEnv(launch, env).ORCA_DSH_GATEWAY).toBeUndefined()
      const patchPath = launch.args[launch.args.indexOf('--patch') + 1]!
      expect(readFileSync(patchPath, 'utf8')).not.toContain('orca-local-gateway')
    } finally {
      await launch.release?.()
    }
  })

  it('uses the same additive route for new chats and discovery without writing either key', async () => {
    vi.spyOn(shellCache, 'cachedLoginShellVariable').mockReturnValue('gateway-test-only')
    const root = tempDir('dsh-local-')
    const gateway: DshLocalGateway = {
      enabled: true,
      baseUrl: 'http://127.0.0.1:8080/v1',
      api: 'openai-completions',
      model: 'team/test-model'
    }
    const launch = await resolveDshLaunch({
      root,
      sessionId: 'gateway',
      inheritedEnv: {},
      baseEnv: { ORCA_DSH_GATEWAY_API_KEY: 'gateway-test-only' },
      gateway
    })
    try {
      const listing = DSH_LAUNCH_SPEC.modelDiscovery
      if (listing.kind !== 'session' || !listing.argsInSessionFolder) {
        throw new Error('Missing DSH session discovery')
      }
      const args = await listing.argsInSessionFolder(root, [], launch.env)
      for (const argv of [launch.args, args]) {
        const patch = readFileSync(argv[argv.indexOf('--patch') + 1]!, 'utf8')
        expect(patch).not.toMatch(/gateway-test-only|sk-test/)
        expect(JSON.parse(patch)).toContainEqual({
          id: 'acp',
          config: { provider: 'orca-local-gateway', model: 'team/test-model' }
        })
        expect(JSON.parse(patch)).toContainEqual({
          insert: [
            {
              id: 'llm-pi-ai-orca-local-gateway',
              name: '@deepseek-ai/dsh-llm-pi-ai/provider',
              config: {
                provider: 'orca-local-gateway',
                displayName: 'Local gateway',
                api: 'openai-completions',
                baseURL: 'http://127.0.0.1:8080/v1',
                apiKeyEnv: 'ORCA_DSH_GATEWAY_API_KEY',
                models: [{ id: 'team/test-model' }]
              }
            }
          ]
        })
      }
    } finally {
      await launch.release?.()
    }
  })
})

describe('DSH tool-free session store (#67933)', () => {
  it('keeps a tool-free run out of the shared session store and leaves a chat in it', async () => {
    const root = tempDir('dsh-acp-sessions-')
    const dshHome = join(root, '.dsh')
    const inheritedEnv: NodeJS.ProcessEnv = { HOST_KEEP: '1' }
    const tidy = await resolveDshLaunch({
      root,
      inheritedEnv,
      sessionId: 'dsh-tidy-1',
      readOnly: 'reply-only'
    })
    if (!tidy.toolFree) {
      throw new Error('tool-free launch has no run folder')
    }
    const runFolder = tidy.toolFree.cwd
    const patchPath = join(runFolder, 'session-persistence.patch.json')
    expect(tidy.args).toContain(patchPath)
    expect(JSON.parse(readFileSync(patchPath, 'utf8'))).toEqual([
      { id: 'session-persistence-jsonl', config: { root: join(runFolder, 'sessions') } },
      { id: 'session-query-sqlite', disabled: true }
    ])
    expect(statSync(join(runFolder, 'sessions')).isDirectory()).toBe(true)
    expect(resolveProviderChildEnv(tidy, inheritedEnv).DSH_HOME).toBe(dshHome)
    await tidy.release?.()

    const chat = await resolveDshLaunch({ root, inheritedEnv, sessionId: 'dsh-chat-2' })
    expect(chat.toolFree).toBeUndefined()
    await chat.release?.()
    expect(resolveProviderChildEnv(chat, inheritedEnv).DSH_HOME).toBe(dshHome)
  })
})

describe('DSH full-access permission boundary (#73094)', () => {
  it('sets DSH_PERMISSION_MODE=danger-full-access only for full-access launches and scrubs it otherwise', async () => {
    const root = tempDir('dsh-acp-full-access-')
    const inheritedEnv: NodeJS.ProcessEnv = {
      DSH_PERMISSION_MODE: 'workspace-write',
      HOST_KEEP: '1'
    }
    const fullLaunch = await resolveDshLaunch({
      root,
      inheritedEnv,
      sessionId: 'dsh-full-1',
      permissionMode: 'full-access',
      baseEnv: { DSH_PERMISSION_MODE: 'workspace-write' },
      sessionEnv: {
        DSH_PERMISSION_MODE: 'workspace-write',
        'DSH_PERMISSION_MODE=danger-full-access': 'injected'
      }
    })
    const fullChildEnv = resolveProviderChildEnv(fullLaunch, inheritedEnv)
    expect(fullChildEnv.DSH_PERMISSION_MODE).toBe('danger-full-access')
    expect(fullChildEnv['DSH_PERMISSION_MODE=danger-full-access']).toBeUndefined()
    await fullLaunch.release?.()

    // Windows case variants remain deleted while the canonical key survives.
    const winEnv: Record<string, string> = { Dsh_Permission_Mode: 'workspace-write', KEEP: '1' }
    const winInherited: NodeJS.ProcessEnv = {
      dsh_permission_mode: 'workspace-write',
      DSH_PERMISSION_MODE: 'workspace-write'
    }
    const winOverlaid = overlayLaunchEnvironment(
      { env: winEnv, envToDelete: scrubDshAcpEnvironment(winEnv, winInherited, 'win32') },
      'win32',
      DSH_LAUNCH_SPEC.fullAccessEnv
    )
    const winMerged = mergeSessionEnvironment(
      { dsh_permission_mode: 'workspace-write' },
      winOverlaid.env,
      winOverlaid.envToDelete,
      'win32'
    )
    const winChildEnv = resolveProviderChildEnv(
      { env: winMerged.env, envToDelete: winMerged.inheritedEnvToDelete },
      winInherited
    )
    expect(winChildEnv.DSH_PERMISSION_MODE).toBe('danger-full-access')
    expect(winChildEnv.Dsh_Permission_Mode).toBeUndefined()
    expect(winChildEnv.dsh_permission_mode).toBeUndefined()

    const dangerInherited: NodeJS.ProcessEnv = { DSH_PERMISSION_MODE: 'danger-full-access' }
    for (const readOnly of ['look-around', 'reply-only'] as const) {
      const roLaunch = await resolveDshLaunch({
        root,
        inheritedEnv: dangerInherited,
        sessionId: `dsh-ro-${readOnly}`,
        permissionMode: 'full-access',
        baseEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
        sessionEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
        readOnly
      })
      expect(roLaunch.fullAccess).toBe(false)
      expect(resolveProviderChildEnv(roLaunch, dangerInherited).DSH_PERMISSION_MODE).toBeUndefined()
      await roLaunch.release?.()
    }

    for (const mode of ['ask', 'accept-edits', 'own'] as const) {
      const restricted = await resolveDshLaunch({
        root,
        inheritedEnv: dangerInherited,
        sessionId: `dsh-mode-${mode}`,
        permissionMode: mode,
        baseEnv: { DSH_PERMISSION_MODE: 'danger-full-access' },
        sessionEnv: { DSH_PERMISSION_MODE: 'danger-full-access' }
      })
      await restricted.release?.()
      expect(
        resolveProviderChildEnv(restricted, dangerInherited).DSH_PERMISSION_MODE
      ).toBeUndefined()
    }
  })

  it('requires a restart when switching DSH between ask and full-access', async () => {
    const makeSession = (fullAccess: boolean, permission: AgentChatPermissionChoice) => ({
      spec: DSH_LAUNCH_SPEC,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: live permission checks read only connection.kept.agentExited.
      connection: { kept: { agentExited: false } } as LivePermissionSession['connection'],
      options: new AcpStructuredOptions(DSH_LAUNCH_SPEC.dialect),
      turns: { running: false },
      ...acpLaunchPermission(DSH_LAUNCH_SPEC, fullAccess, permission)
    })

    const askSession = makeSession(false, 'ask')
    expect(acpModeTakesLive(askSession, 'full-access')).toBe(false)
    await applyAcpPermissionModeWithDeferral(askSession, 'full-access', { timeoutMs: 1_000 })
    expect(acpRunningPermission(askSession)).toBe('ask')
    expect(acpPermissionModeRequiresAcquisition(askSession, 'full-access')).toBe(true)

    const fullSession = makeSession(true, 'full-access')
    expect(fullSession.launchArgsGrantFullAccess).toBe(true)
    expect(acpModeTakesLive(fullSession, 'ask')).toBe(false)
    await applyAcpPermissionModeWithDeferral(fullSession, 'ask', { timeoutMs: 1_000 })
    expect(acpRunningPermission(fullSession)).toBe('full-access')
    expect(acpPermissionModeRequiresAcquisition(fullSession, 'ask')).toBe(true)
  })
})

describe('DSH saved session permissions (#76733)', () => {
  it.each([
    { saved: ['workspace-write', 'ask'], full: true, runs: ['workspace-write', 'ask'], kept: true },
    {
      saved: ['workspace-write', 'never'],
      full: true,
      runs: ['workspace-write', 'ask'],
      kept: true
    },
    { saved: ['read-only', null], full: true, runs: ['read-only', 'ask'], kept: true },
    { saved: ['danger-full-access', 'ask'], full: true, runs: ['danger-full-access', 'ask'] },
    { saved: [null, 'ask'], full: true, runs: ['danger-full-access', 'ask'] },
    { saved: ['danger-full-access', 'never'], full: true, runs: ['danger-full-access', 'never'] },
    { saved: [null, null], full: true, runs: ['danger-full-access', 'never'] },
    { saved: ['danger-full-access', 'never'], full: false, runs: ['workspace-write', 'ask'] },
    { saved: [null, null], full: false, runs: ['workspace-write', 'ask'] }
  ])(
    'opens $saved with full access $full as $runs and logs no grant',
    async ({ saved, full, runs, kept }) => {
      const opened = await openSavedDshSession(saved, full)
      expect(opened.running()).toEqual(runs)
      expect(opened.appended).not.toContain('danger-full-access')
      expect(opened.appended).not.toContain('never')
      expect(await opened.reopenNotice()).toBe(kept ? 'dsh-sandbox-kept' : null)
    }
  )

  it('reopens with the saved sandbox even if the notice folder disappeared', async () => {
    const opened = await openSavedDshSession(['workspace-write', 'never'], true, {
      removeLaunchFolder: true
    })
    expect(opened.running()).toEqual(['workspace-write', 'ask'])
    expect(await opened.reopenNotice()).toBeNull()
  })

  it('refuses an Ask session whose elevated settings cannot be revoked', async () => {
    await expect(
      openSavedDshSession(['danger-full-access', 'never'], false, { revocable: false })
    ).rejects.toThrow('DSH cannot apply this permission')
  })
})

describe('DSH entries that wait for permissionPresets (#78767)', () => {
  it.each([
    // DSH copies a reported 'danger-full-access' into every subagent's log.
    { full: true, launched: 'danger-full-access', reported: 'custom', other: 'workspace-write' },
    {
      full: false,
      launched: 'workspace-write',
      reported: 'workspace-write',
      other: 'danger-full-access'
    }
  ])(
    'cannot put a grant in a session log with full access $full',
    async ({ full, launched, reported, other }) => {
      const opened = await openSavedDshSession([null, null], full)
      expect(opened.presets?.current(opened.session)).toBe(reported)
      expect(() => opened.presets?.set(opened.session, launched)).not.toThrow()
      expect(() => opened.presets?.set(opened.session, other)).toThrow()
      expect(() => opened.presets?.apply(opened.session, other)).toThrow()
      expect(opened.appended).toEqual([])
    }
  )
})

type ProvidedDshPresets = {
  current: (session: object) => string
  set: (session: object, name: string) => void
  apply: (session: object, name: string) => void
}

/** Runs the generated DSH plugin against DSH's own rule: last logged value, else the launch default. */
async function openSavedDshSession(
  [savedSandbox, savedApproval]: (string | null)[],
  fullAccess: boolean,
  { revocable = true, removeLaunchFolder = false } = {}
) {
  const dir = tempDir('dsh-plugin-')
  const unused = async (): Promise<string> => {
    throw new Error('DSH writes only to its own folder')
  }
  const launch = await DSH_LAUNCH_SPEC.instructions?.launch({
    text: '',
    fullAccess,
    file: unused,
    folder: unused,
    emptyFolder: async () => dir,
    env: {},
    cwd: dir,
    version: null
  })
  const logged = { sandbox: savedSandbox ?? undefined, approval: savedApproval ?? undefined }
  const appended: string[] = []
  const session = {
    header: {},
    append: (type: string, data: { mode?: string; policy?: string }) => {
      appended.push(data.mode ?? data.policy ?? type)
      if (revocable) {
        logged.sandbox = data.mode ?? logged.sandbox
        logged.approval = data.policy ?? logged.approval
      }
    }
  }
  const sandbox = () => logged.sandbox ?? (fullAccess ? 'danger-full-access' : 'workspace-write')
  const policy = fullAccess ? 'never' : 'ask'
  const created: ((event: { agent: { session: typeof session } }) => void)[] = []
  let presets: ProvidedDshPresets | undefined
  const plugin = await import(pathToFileURL(join(dir, 'orca-instructions.mjs')).href)
  plugin.apply({
    sandboxPolicy: { resolve: () => ({ mode: sandbox() }), overrideOf: () => logged.sandbox },
    approval: { config: { policy }, overrideOf: () => logged.approval },
    on: (_event: string, listener: (typeof created)[number]) => created.push(listener),
    get: () => undefined,
    provide: (name: string, service: ProvidedDshPresets) => {
      if (name === 'permissionPresets') {
        presets = service
      }
    }
  })
  if (removeLaunchFolder) {
    await launch?.release?.()
  }
  created.forEach((listener) => listener({ agent: { session } }))
  return {
    session,
    presets,
    appended,
    running: () => [sandbox(), logged.approval ?? policy],
    reopenNotice: async () => (await launch?.reopenNotice?.()) ?? null
  }
}

function resolveDshLaunch(input: {
  root: string
  resolveCommand?: () => string
  refreshAfterMissingProgram?: () => Promise<void>
  gateway?: DshLocalGateway
  nativeChatInheritShellEnvironment?: boolean
  inheritedEnv: NodeJS.ProcessEnv
  sessionId: string
  permissionMode?: AgentChatPermissionChoice
  baseEnv?: Record<string, string>
  launchEnv?: Record<string, string>
  sessionEnv?: Record<string, string>
  readOnly?: ReadOnlySessionMode
}) {
  const {
    root,
    inheritedEnv,
    sessionId,
    permissionMode = 'ask',
    baseEnv,
    sessionEnv,
    readOnly
  } = input
  const workspace = join(root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const record: AgentSessionRecord = {
    schemaVersion: 2,
    sessionId,
    provider: 'dsh',
    lease: {
      sessionId,
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'test-key',
      claimStatus: 'released',
      unreconciled: false,
      deathEvidence: null
    },
    createdAt: 1,
    updatedAt: 1,
    location: {
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: 'ws-1',
      workspaceKind: 'folder'
    },
    launchDirectory: workspace,
    accountHome: { variable: 'DSH_HOME', path: join(root, '.dsh') },
    providerHandleChain: []
  }
  const resolve = composeStructuredLaunch(
    acpStructuredAgentDefinition(DSH_LAUNCH_SPEC),
    {
      store: {
        selectWritableRecord: () => ({ kind: 'writable', record }),
        requireWritableRecord: () => record,
        pinLaunchDirectory: async () => record
      },
      resolveWorkspacePath: async () => workspace,
      resolveBaseEnvironment: async () => ({
        HOME: root,
        PATH: '/usr/bin:/bin',
        DEEPSEEK_API_KEY: 'sk-test',
        ...baseEnv
      }),
      resolveAgentEnvironment: async () => ({}),
      resolveAgentLaunchEnv: () => input.launchEnv ?? {},
      refreshAfterMissingProgram: input.refreshAfterMissingProgram,
      resolveCommandSettings: () => ({
        dshLocalGateway: input.gateway,
        agentDefaultEnv: { dsh: input.launchEnv ?? {} },
        nativeChatInheritShellEnvironment: input.nativeChatInheritShellEnvironment
      }),
      ...(sessionEnv ? { resolveSessionEnv: async () => sessionEnv } : {}),
      ...(readOnly ? { readOnlySession: () => readOnly } : {})
    },
    acpStructuredLaunchPart(DSH_LAUNCH_SPEC, {
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: input.resolveCommand ?? (() => '/usr/local/bin/dsh'),
      resolveLaunchArgs: () => [],
      probeVersion: async () => ({ version: '0.2.2' }),
      inheritedEnv,
      dataDirectory: join(root, 'data')
    })
  )
  return resolve({
    identity: {
      sessionId,
      workspaceId: 'ws-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      agent: 'dsh',
      providerHandle: null
    },
    spawnToken: `spawn-${sessionId}`,
    permissionMode
  })
}
