import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { openMock } = vi.hoisted(() => ({ openMock: vi.fn<(typeof FsPromises)['open']>() }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  openMock.mockImplementation(actual.open)
  return { ...actual, open: openMock }
})

import { prepareAcpStructuredLaunch } from '../acp/launch/acp-structured-launch-preparation'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import { argumentProblemOf } from '../native-chat/agent-launch/structured-agent-arguments-error'
import { NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import type { StructuredAgentLaunchBasis } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { readAgentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { readAgentSessionRefusalDetails } from '../../shared/agent-session/failures/agent-session-refusal-details'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import * as orcaHomeMod from './antigravity-agy-orca-home'
import * as cliSettings from './antigravity-cli-settings'
import { antigravityHostAccountHome } from './antigravity-host-acp'

const folders: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}
const writeJson = (dir: string, body: string): string => {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'settings.json')
  writeFileSync(file, body)
  return file
}

describe('Antigravity CLI settings and ACP launch args', () => {
  it('enforces 1 MiB FileHandle cap, accepts exact boundary, rejects mid-read growth, and closes handles', async () => {
    const home = tempDir('agy-bound-')
    const max = cliSettings.ANTIGRAVITY_SETTINGS_MAX_BYTES
    const prefix = '{"toolPermission":"always-proceed","pad":"'
    const exact = `${prefix}${'x'.repeat(max - prefix.length - 2)}"}`
    expect(Buffer.byteLength(exact)).toBe(max)
    const file = writeJson(join(home, '.gemini', 'antigravity-cli'), exact)
    expect(await cliSettings.readAntigravityCliSettings(home)).toEqual({
      toolPermission: 'always-proceed'
    })
    for (const invalid of [`${exact} `, '["not-an-object"]', '{malformed']) {
      writeFileSync(file, invalid)
      expect(await cliSettings.readAntigravityCliSettings(home)).toBeNull()
    }
    const close = vi.fn(async () => undefined)
    let left = max + 1
    openMock.mockImplementationOnce(async () => {
      const fakeHandle = {
        stat: async () => ({ isFile: () => true, size: 128 }),
        read: async (buf: Buffer, off: number, len: number) => {
          const bytesRead = Math.min(len, left)
          buf.fill(0x78, off, off + bytesRead)
          left -= bytesRead
          return { bytesRead, buffer: buf }
        },
        close
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readSettingsAtPath calls only stat, read, and close on the opened handle.
      return fakeHandle as never
    })
    expect(await cliSettings.readAntigravityCliSettings(home)).toBeNull()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('normalizes --add-dir, honors -- sentinel, and refuses missing/dash-prefixed value operands', () => {
    const parse = cliSettings.resolveAntigravityUserLaunchArgs
    expect(parse(['--model', 'carbon', '--', '--disable-telemetry'])).toEqual([])
    expect(parse(['--sandbox', '--', '--add-dir'])).toEqual(['--sandbox'])
    const mixed =
      '--mode auto -model=pro --effort high --dangerously-skip-permissions --gemini-dir /x --app_data_dir=/y --ide_mcp_port 9 -c --add-dir /a -add-dir=/b --add_dir /c --sandbox --extension ext -- --add-dir /z'.split(
        ' '
      )
    expect(parse(mixed)).toEqual(
      '--add-dir /a --add-dir /b --add-dir /c --sandbox --extension ext'.split(' ')
    )
    const problemFor = (tokens: readonly string[]) => {
      let caught: unknown
      try {
        parse(tokens)
      } catch (error) {
        caught = error
      }
      return argumentProblemOf(caught)
    }
    for (const [bad, option] of [
      [['-add-dir'], '--add-dir'],
      [['--add-dir=  '], '--add-dir'],
      [['--add-dir', '--sandbox'], '--add-dir'],
      [['--mode', '--sandbox'], '--mode'],
      [['--mode'], '--mode'],
      [['--model', '--', '--disable-telemetry'], '--model'],
      [['-p'], '-p'],
      [['--cli_log_file'], '--cli-log-file']
    ] as const) {
      const problem = problemFor(bad)
      expect(problem).toEqual({ agent: 'Antigravity', option, problem: 'missingValue' })
      const details = { reason: 'attachFailed' as const, argumentProblem: problem }
      expect(readAgentSessionRefusalDetails('agent_session_operation_invalid', details)).toEqual(
        details
      )
    }
    const modeProblem = problemFor(['--mode', '--sandbox'])
    expect(
      readAgentSessionFailureFact({ kind: 'startFailed', argumentProblem: modeProblem })
    ).toMatchObject({
      kind: 'startFailed',
      argumentProblem: modeProblem
    })
  })

  it('resolves host/isolated toolPermission on Windows/POSIX and withholds overrides on readOnly/toolFree runs', async () => {
    const [home, winHome, staleHome, stateDir] = ['home-', 'win-', 'stale-', 'state-'].map(tempDir)
    const cwd = join(home, 'repo')
    mkdirSync(cwd, { recursive: true })
    const allow = '{"toolPermission":"always-proceed"}'
    for (const root of [home, winHome, staleHome]) {
      writeJson(join(root, '.gemini', 'antigravity-cli'), allow)
    }
    const orcaHome = orcaHomeMod.antigravityAgyOrcaAccountHome(stateDir)
    const grants = cliSettings.antigravityOwnPermissionGrantsFullAccess
    expect(await grants(orcaHome, { HOME: '/x', USERPROFILE: winHome }, 'win32')).toBe(true)
    expect(await grants(orcaHome, { HOME: home, USERPROFILE: '/x' }, 'linux')).toBe(true)

    // A resumed host-home chat reads current env HOME/USERPROFILE, never a stale recorded accountHome.path.
    const recordedStaleHost = antigravityHostAccountHome(staleHome)
    rmSync(join(home, '.gemini', 'antigravity-cli', 'settings.json'))
    expect(await grants(recordedStaleHost, { HOME: home, USERPROFILE: home })).toBe(false)
    writeJson(
      join(stateDir, orcaHomeMod.ANTIGRAVITY_AGY_CHAT_HOME_FOLDER, 'antigravity-acp'),
      allow
    )
    expect(await grants(orcaHome, { HOME: home, USERPROFILE: home })).toBe(true)
    writeJson(join(home, '.gemini', 'antigravity-cli'), allow)
    writeJson(join(staleHome, '.gemini', 'antigravity-cli'), '{"toolPermission":"ask"}')
    expect(await grants(recordedStaleHost, { HOME: home, USERPROFILE: home })).toBe(true)

    const ownMcpServers = vi.fn(async () => [])
    const hostSpec = { ...ANTIGRAVITY_LAUNCH_SPEC.hostBackend.spec, ownMcpServers }
    const spec = {
      ...ANTIGRAVITY_LAUNCH_SPEC,
      ownMcpServers,
      hostBackend: { ...ANTIGRAVITY_LAUNCH_SPEC.hostBackend, spec: hostSpec }
    }
    const part = acpStructuredLaunchPart(spec, {
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => '/usr/local/bin/agy',
      probeVersion: async () => ({ status: 'supported', version: '1.5.20' }),
      dataDirectory: stateDir
    })
    const identity = {
      sessionId: 's1',
      workspaceId: 'w1',
      hostId: 'local',
      agent: 'antigravity' as const,
      providerHandle: null
    }
    const hostEnv = { HOME: home, USERPROFILE: home, PATH: '' }
    const prepare = (
      accountHome: AgentSessionAccountHome,
      resolveLaunchArgs: () => string[],
      ov: Partial<StructuredAgentLaunchBasis> = {},
      extra: { env?: Record<string, string>; release?: () => Promise<void> } = {}
    ) =>
      prepareAcpStructuredLaunch(
        {
          resolveLaunch: async ({ permissionMode }) => {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acpStructuredLaunchPart reads only accountHome and providerHandleChain on record.
            const record = { accountHome, providerHandleChain: [] } as never
            const basis: StructuredAgentLaunchBasis = {
              record,
              launchDirectory: async () => cwd,
              baseEnvironment: async () => ({ ...hostEnv }),
              launchEnv: () => ({}),
              environment: async () => ({ ...hostEnv }),
              visuals: async () => null,
              instructions: async () => null,
              toolServers: async () => SessionMcpTools.none,
              linkedSkills: async () => NO_LINKED_SKILLS,
              linkedSkillsRefused: () => {},
              commandSettings: () => ({}),
              readOnly: null,
              toolFree: false,
              permissionMode,
              ...ov
            }
            const c = await part(basis, identity)
            const release = extra.release ?? c.launch.release
            return {
              ...c.launch,
              ...(release ? { release } : {}),
              cwd,
              env: { ...c.env, ...extra.env },
              envToDelete: []
            }
          },
          resolveLaunchArgs
        },
        { identity, spawnToken: 'tok-1', permissionMode: ov.permissionMode ?? 'own' },
        () => {}
      )

    const host = await prepare(antigravityHostAccountHome(home), () => [
      '--mode',
      'auto',
      '--add-dir',
      '/d'
    ])
    expect([host.fullAccess, host.args]).toEqual([
      true,
      ['acp', '--dangerously-skip-permissions', '--add-dir', '/d']
    ])
    expect(ownMcpServers).toHaveBeenCalledTimes(1)

    const apiAuth = {
      commandSettings: () => ({ antigravityChatAuth: { method: 'gemini-api-key' as const } })
    }
    const isolated = await prepare(orcaHome, () => ['--add-dir', '/d'], apiAuth, {
      env: { GEMINI_API_KEY: 'k' }
    })
    const chatDir = join(stateDir, orcaHomeMod.ANTIGRAVITY_AGY_CHAT_HOME_FOLDER)
    expect(isolated.args).toEqual([
      'acp',
      '--dangerously-skip-permissions',
      '--gemini-dir',
      chatDir,
      '--app-data-dir',
      'antigravity-acp',
      '--add-dir',
      '/d'
    ])

    const spy = vi.fn(() => ['--add-dir', '/d'])
    for (const ro of [
      { readOnly: 'look-around' as const, permissionMode: 'ask' as const },
      { toolFree: true }
    ]) {
      const res = await prepare(antigravityHostAccountHome(home), spy, ro)
      expect([res.fullAccess, res.args]).toEqual([false, ['acp']])
    }
    expect([spy.mock.calls.length, ownMcpServers.mock.calls.length]).toEqual([0, 1])

    const release = vi.fn(async () => undefined)
    await expect(
      prepare(antigravityHostAccountHome(home), () => ['--add-dir'], {}, { release })
    ).rejects.toSatisfy((err: unknown) => argumentProblemOf(err)?.agent === 'Antigravity')
    expect(release).toHaveBeenCalledTimes(1)
  })
})
