import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { YOLO_TUI_AGENT_ENV } from '#shared/agent-launch/permissions/tui-agent-permissions'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  isValidEnvironmentVariableName,
  overlayLaunchEnvironment
} from '#shared/shell/launch/environment-overlay'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { ReadOnlySessionMode } from '../bots/bot-look-around-policy'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import { structuredAgentLaunchEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
import { mergeSessionEnvironment } from '../runtime/agent-session/environment/structured-session-child-env'
import { composeStructuredLaunch } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { DSH_LAUNCH_SPEC, scrubDshAcpEnvironment } from './dsh-acp-launch-spec'

const folders: string[] = []
afterEach(() => {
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

describe('DSH manual compaction (#63983)', () => {
  it('advertises /compact capability', () => {
    expect(acpStructuredAgentDefinition(DSH_LAUNCH_SPEC).capabilities.compact).toBe(true)
  })

  it('runs DSH command-compact and finishes the prompt without a model step', async () => {
    const plugin = await applyCompactionPlugin(() =>
      Promise.resolve({
        result: { kind: 'success', text: 'Compacted 2 history items (~10 tokens).' }
      })
    )
    const agent = compactionAgent()
    const message = compactionMessage('m-ok')
    plugin.emit('agent/inbox/inserted', { agent, message })

    expect(plugin.execute).toHaveBeenCalledWith(agent, '/compact', [], expect.any(AbortSignal))
    await expect(
      plugin.preStep({ messages: [message] }, () =>
        Promise.reject(new Error('the model step must not run'))
      )
    ).resolves.toEqual({ kind: 'enter', messages: [] })
  })

  it('fails the prompt with DSH command error and drops the returned inbox message', async () => {
    const plugin = await applyCompactionPlugin(() =>
      Promise.resolve({ result: { kind: 'error', text: 'Usage: /compact (no arguments)' } })
    )
    const agent = compactionAgent()
    const message = compactionMessage('m-error')
    plugin.emit('agent/inbox/inserted', { agent, message })

    const next = () => Promise.resolve({ kind: 'enter' as const, messages: [message] })
    await expect(plugin.preStep({ messages: [message] }, next)).rejects.toThrow(
      'Usage: /compact (no arguments)'
    )
    plugin.emit('agent/inbox/inserted', { agent, message })
    expect(agent.inbox.remove).toHaveBeenCalledWith('m-error')
    expect(plugin.execute).toHaveBeenCalledTimes(1)
  })

  it('leaves ordinary messages and other commands to the model', async () => {
    const plugin = await applyCompactionPlugin(() =>
      Promise.resolve({ result: { kind: 'success', text: 'unused' } })
    )
    const agent = compactionAgent()
    const message = compactionMessage('m-normal', 'hello /compact')
    plugin.emit('agent/inbox/inserted', { agent, message })

    expect(plugin.execute).not.toHaveBeenCalled()
    const decision = { kind: 'enter' as const, messages: [message] }
    await expect(
      plugin.preStep({ messages: [message] }, () => Promise.resolve(decision))
    ).resolves.toBe(decision)
  })
})

type CompactionMessage = {
  id: string
  source: { kind: string }
  content: { type: 'text'; text: string }[]
}

type CompactionDecision =
  | { kind: 'enter'; messages: readonly CompactionMessage[] }
  | { kind: 'reject' }

type CompactionAgent = {
  session: { header: { origin?: string } }
  inbox: { remove: (id: string) => boolean }
}

type CompactionPreStep = (
  payload: { messages: CompactionMessage[] },
  next: () => Promise<CompactionDecision>
) => Promise<CompactionDecision>

function compactionAgent(): CompactionAgent {
  return {
    session: { header: { origin: 'root' } },
    inbox: { remove: vi.fn((_id: string) => true) }
  }
}

function compactionMessage(id: string, text = '/compact'): CompactionMessage {
  return { id, source: { kind: 'user' }, content: [{ type: 'text', text }] }
}

async function applyCompactionPlugin(
  execution: () => Promise<{ result?: { kind: 'success' | 'error'; text?: string } }>
) {
  const dir = tempDir('dsh-compaction-plugin-')
  const unused = async (): Promise<string> => {
    throw new Error('DSH writes only to its own folder')
  }
  await DSH_LAUNCH_SPEC.instructions?.launch({
    text: '',
    fullAccess: false,
    file: unused,
    folder: unused,
    emptyFolder: async () => dir,
    env: {},
    cwd: dir,
    version: null
  })
  const plugin = (await import(pathToFileURL(join(dir, 'orca-compaction.mjs')).href)) as {
    apply(ctx: { get(name: string): unknown; on(event: string, listener: unknown): void }): void
  }
  const inserted: ((payload: { agent: CompactionAgent; message: CompactionMessage }) => void)[] = []
  const discarded: ((payload: { message: CompactionMessage }) => void)[] = []
  const preStep: CompactionPreStep[] = []
  const execute = vi.fn(
    async (
      _agent: CompactionAgent,
      _line: string,
      _attachments: readonly unknown[],
      _signal: AbortSignal
    ) => execution()
  )
  plugin.apply({
    get(name: string) {
      return name === 'commands' ? { find: () => ({ name: 'compact' }), execute } : undefined
    },
    on(event: string, listener: unknown) {
      if (event === 'agent/inbox/inserted') {
        inserted.push(listener as (typeof inserted)[number])
      } else if (event === 'agent/inbox/discarded') {
        discarded.push(listener as (typeof discarded)[number])
      } else if (event === 'agent/pre-step') {
        preStep.push(listener as CompactionPreStep)
      }
    }
  })
  return {
    execute,
    emit(event: string, payload: unknown) {
      if (event === 'agent/inbox/inserted') {
        for (const listener of inserted) {
          listener(payload as { agent: CompactionAgent; message: CompactionMessage })
        }
      } else if (event === 'agent/inbox/discarded') {
        for (const listener of discarded) {
          listener(payload as { message: CompactionMessage })
        }
      }
    },
    preStep(
      payload: { messages: CompactionMessage[] },
      next: () => Promise<CompactionDecision>
    ): Promise<CompactionDecision> {
      return preStep[0]!(payload, next)
    }
  }
}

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
    launchEnv,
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
      resolveAgentLaunchEnv: () => launchEnv ?? {},
      ...(sessionEnv ? { resolveSessionEnv: async () => sessionEnv } : {}),
      ...(readOnly ? { readOnlySession: () => readOnly } : {})
    },
    acpStructuredLaunchPart(DSH_LAUNCH_SPEC, {
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => join(root, 'bin', 'dsh'),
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
