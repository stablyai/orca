import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyAcpConversation } from '../acp/conversation-copy/acp-conversation-copy'
import { AcpStructuredLane } from '../acp/journal/acp-structured-lane'
import { acpProcessCwd } from '../acp/launch/acp-launch-invocation'
import { checkAcpLaunchVersion } from '../acp/launch/acp-launch-version'
import type { AcpStructuredLaunch } from '../acp/launch/acp-structured-launch-resolution'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { FakeAcpChild } from '../acp/process/testing/acp-scripted-connection.test-fixture'
import { AcpStructuredPrompts } from '../acp/requests/acp-structured-prompts'
import type { AcpStructuredChild } from '../acp/session/children/acp-structured-child'
import { initializeAcpStructuredSession } from '../acp/session/start/acp-structured-handshake'
import { spawnAcpStructuredConnection } from '../acp/session/start/acp-structured-spawn'
import { createStructuredAgentSessionLogger } from '../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import { resolveAntigravityUserLaunchArgs } from './antigravity-cli-settings'
import { resolveAntigravityProcessCwd } from './antigravity-process-cwd'

function readParamCwd(params: unknown): unknown {
  return typeof params === 'object' && params !== null && 'cwd' in params ? params.cwd : undefined
}

const hostPlatform = process.platform
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
const folders: string[] = []

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
}

async function testWindowsProfileDir(): Promise<string> {
  if (hostPlatform !== 'win32') {
    return 'C:\\Users\\tester'
  }
  const dir = await mkdtemp(join(tmpdir(), 'orca-agy-win-profile-'))
  folders.push(dir)
  return dir
}

afterEach(async () => {
  if (originalPlatformDescriptor) {
    Object.defineProperty(process, 'platform', originalPlatformDescriptor)
  }
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('Antigravity Windows WSL UNC process cwd', () => {
  it('relocates Windows WSL UNC spawn cwds to a local Windows folder while leaving local and POSIX paths untouched', async () => {
    const winEnv = { USERPROFILE: 'C:\\Users\\tester' }
    const winOptions = { platform: 'win32' as const, isDirectory: () => true }
    for (const wslPath of [
      '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo',
      '\\\\WSL.LOCALHOST\\Ubuntu-24.04\\home\\tester\\repo',
      '\\\\wsl$\\Ubuntu\\home\\tester\\repo',
      '//wsl.localhost/Ubuntu/home/tester/repo',
      '\\\\?\\UNC\\wsl.localhost\\Ubuntu\\home\\tester\\repo',
      '\\\\?\\UNC\\wsl$\\Ubuntu\\home\\tester\\repo'
    ]) {
      expect(await resolveAntigravityProcessCwd(wslPath, winEnv, winOptions)).toBe(
        'C:\\Users\\tester'
      )
    }

    // Case-insensitive Windows env key lookup.
    expect(
      await resolveAntigravityProcessCwd(
        '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo',
        { UserProfile: 'D:\\Profiles\\tester' },
        winOptions
      )
    ).toBe('D:\\Profiles\\tester')

    // Regular Windows paths and non-WSL UNC shares stay unchanged.
    expect(await resolveAntigravityProcessCwd('C:\\work\\repo', winEnv, winOptions)).toBe(
      'C:\\work\\repo'
    )
    expect(
      await resolveAntigravityProcessCwd('\\\\fileserver\\share\\repo', winEnv, winOptions)
    ).toBe('\\\\fileserver\\share\\repo')

    // POSIX hosts never rewrite paths, even literal //wsl.localhost paths.
    for (const platform of ['darwin', 'linux'] as const) {
      expect(await resolveAntigravityProcessCwd('/home/tester/repo', {}, { platform })).toBe(
        '/home/tester/repo'
      )
      expect(
        await resolveAntigravityProcessCwd(
          '//wsl.localhost/Ubuntu/home/tester/repo',
          {},
          { platform }
        )
      ).toBe('//wsl.localhost/Ubuntu/home/tester/repo')
    }
  })

  it('falls back cleanly when USERPROFILE is missing, invalid, WSL UNC, or absent on disk', async () => {
    const wslPath = '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo'

    expect(
      await resolveAntigravityProcessCwd(
        wslPath,
        { USERPROFILE: '   ', HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\drive-home' },
        {
          platform: 'win32',
          homedir: () => 'C:\\Users\\os-home',
          tmpdir: () => 'C:\\Windows\\Temp',
          isDirectory: () => true
        }
      )
    ).toBe('C:\\Users\\drive-home')

    expect(
      await resolveAntigravityProcessCwd(
        wslPath,
        { USERPROFILE: '\\\\wsl.localhost\\Ubuntu\\home\\tester' },
        {
          platform: 'win32',
          homedir: () => 'C:\\Users\\os-home',
          tmpdir: () => 'C:\\Windows\\Temp',
          isDirectory: () => true
        }
      )
    ).toBe('C:\\Users\\os-home')

    expect(
      await resolveAntigravityProcessCwd(
        wslPath,
        { USERPROFILE: 'relative\\profile' },
        {
          platform: 'win32',
          homedir: () => {
            throw new Error('no home')
          },
          tmpdir: () => 'C:\\Windows\\Temp',
          isDirectory: () => true
        }
      )
    ).toBe('C:\\Windows\\Temp')

    expect(
      await resolveAntigravityProcessCwd(
        wslPath,
        { USERPROFILE: 'C:\\Users\\missing' },
        {
          platform: 'win32',
          homedir: () => 'C:\\Users\\also-missing',
          tmpdir: () => 'C:\\Windows\\Temp',
          isDirectory: async (dir) => dir === 'C:\\Windows\\Temp'
        }
      )
    ).toBe('C:\\Windows\\Temp')
  })

  it('resolves relative --add-dir and --log-file against the WSL workspace when agy.exe spawns elsewhere', () => {
    const wslPath = '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo'
    expect(
      resolveAntigravityUserLaunchArgs(
        [
          '--add-dir',
          '../shared',
          '--add-dir',
          '/home/tester/other',
          '--add-dir',
          'C:\\local\\extra',
          '--log-file',
          './agy.log'
        ],
        'C:\\Users\\tester',
        'win32',
        wslPath
      )
    ).toEqual([
      '--add-dir',
      '\\\\wsl.localhost\\Ubuntu\\home\\tester\\shared',
      '--add-dir',
      '\\\\wsl.localhost\\Ubuntu\\home\\tester\\other',
      '--add-dir',
      'C:\\local\\extra',
      '--log-file',
      '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo\\agy.log'
    ])

    // Regular Windows and POSIX workspaces keep relative flags untouched.
    expect(
      resolveAntigravityUserLaunchArgs(
        ['--add-dir', '../shared', '--log-file', './agy.log'],
        'C:\\Users\\tester',
        'win32',
        'C:\\work\\repo'
      )
    ).toEqual(['--add-dir', '../shared', '--log-file', './agy.log'])
  })

  it('spawns agy.exe in a local Windows folder while passing WSL UNC paths to session/new, session/load, and session/resume', async () => {
    setPlatform('win32')
    const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-agy-wsl-cwd-'))
    folders.push(dataDirectory)
    const userProfile = await testWindowsProfileDir()

    const runStart = async (input: {
      cwd: string
      resume?: { sessionId: string; capabilities: { loadSession?: boolean; resume?: boolean } }
    }) => {
      const children: FakeAcpChild[] = []
      const observedSessionRequests: { method: string; cwd: unknown }[] = []
      const launch: AcpStructuredLaunch = {
        spec: ANTIGRAVITY_LAUNCH_SPEC,
        command: 'C:\\Users\\tester\\AppData\\Local\\agy\\bin\\agy.exe',
        prefixArgs: [],
        args: ['acp'],
        cwd: input.cwd,
        env: { USERPROFILE: userProfile },
        envToDelete: [],
        fullAccess: false,
        resume: input.resume
          ? {
              sessionId: input.resume.sessionId,
              key: 'k1',
              mayBeUnsaved: async () => false,
              lossKeys: []
            }
          : null
      }

      const acquire = {
        identity: {
          sessionId: 'chat-1',
          workspaceId: 'w1',
          hostId: 'local',
          agent: 'antigravity' as const,
          providerHandle: null
        },
        fence: 1,
        spawnToken: 'tok',
        signal: new AbortController().signal,
        events: undefined
      }

      const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
      const prompts = new AcpStructuredPrompts(
        () => null,
        () => false
      )

      const { connection, launchPermission } = await spawnAcpStructuredConnection({
        deps: {
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          dataDirectory,
          resolveLaunch: async () => launch,
          readLaunch: async () => launch,
          connect: (processLaunch, connOptions) => {
            const child = new FakeAcpChild(processLaunch, connOptions)
            children.push(child)
            child.agent.on('initialize', (frame) =>
              child.agent.reply(frame, {
                protocolVersion: 1,
                agentCapabilities: {
                  loadSession: input.resume?.capabilities.loadSession ?? false,
                  sessionCapabilities: input.resume?.capabilities.resume ? { resume: {} } : {}
                }
              })
            )
            const listedModels = {
              currentModelId: 'gemini-4-neon-high',
              availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
            }
            for (const method of ['session/new', 'session/load', 'session/resume'] as const) {
              child.agent.on(method, (frame) => {
                observedSessionRequests.push({ method, cwd: readParamCwd(frame.params) })
                child.agent.reply(frame, {
                  ...(method === 'session/new' ? { sessionId: 'sess-new' } : {}),
                  models: listedModels
                })
              })
            }
            child.agent.on('session/set_config_option', (frame) =>
              child.agent.reply(frame, {
                configOptions: [
                  {
                    id: 'mode',
                    name: 'Mode',
                    type: 'select',
                    category: 'mode',
                    currentValue: 'default',
                    options: [{ value: 'default', name: 'Default' }]
                  }
                ]
              })
            )
            return child
          }
        },
        acquire,
        run: acquire,
        launch,
        sessionId: 'chat-1',
        now: () => 100,
        abandoned: () => false,
        closedBeforeSpawn: () => {},
        slot: { lane: null, reattaching: false, history: null },
        whenLane: (deliver) => deliver(),
        options,
        prompts,
        getSession: () => null,
        onConnectionLost: () => {},
        onExit: () => {},
        track: () => {}
      })

      const makeLane = (providerSessionId: string) =>
        new AcpStructuredLane({
          sink: { tryAppendTransition: () => ({ accepted: true }) },
          sessionId: 'chat-1',
          agent: 'antigravity',
          agentName: 'Antigravity',
          generation: 'g1',
          providerSessionId,
          dialect: ANTIGRAVITY_LAUNCH_SPEC.dialect,
          logger: createStructuredAgentSessionLogger(),
          onInputAccepted: () => {},
          onFailed: () => {},
          now: () => 100
        })
      const childState: AcpStructuredChild = {
        ended: false,
        closeRequested: false,
        journalClosed: null,
        connection,
        spec: ANTIGRAVITY_LAUNCH_SPEC,
        cwd: launch.cwd,
        ...launchPermission,
        lane: null,
        turns: null,
        options,
        prompts,
        events: undefined,
        sessionId: 'chat-1',
        fence: 1,
        acquisitionGeneration: 'g1',
        failureClose: null,
        exitObservedAt: null,
        open: async () => {
          throw new Error('unused')
        },
        dispose: () => {}
      }

      try {
        await initializeAcpStructuredSession({
          acquire,
          signal: new AbortController().signal,
          deps: {
            spec: ANTIGRAVITY_LAUNCH_SPEC,
            dataDirectory,
            resolveLaunch: async () => launch,
            readLaunch: async () => launch,
            connect: () => {
              throw new Error('unused')
            },
            now: () => 100
          },
          generation: 'g1',
          launch,
          connection,
          options,
          prompts,
          child: childState,
          abandoned: () => false,
          lanes: {
            create: (providerSessionId) => makeLane(providerSessionId),
            clear: () => {},
            finishLoad: () => []
          },
          onSettled: () => {},
          onSessionLost: () => {}
        })
      } finally {
        await connection.close()
      }

      return { spawnCwd: children[0]?.launch.cwd, observedSessionRequests }
    }

    const wslLocalhost = '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo'
    const wslDollar = '\\\\wsl$\\Ubuntu\\home\\tester\\repo'

    const newLocalhost = await runStart({ cwd: wslLocalhost })
    expect(newLocalhost.spawnCwd).toBe(userProfile)
    expect(newLocalhost.observedSessionRequests).toEqual([
      { method: 'session/new', cwd: wslLocalhost }
    ])

    const newDollar = await runStart({ cwd: wslDollar })
    expect(newDollar.spawnCwd).toBe(userProfile)
    expect(newDollar.observedSessionRequests).toEqual([{ method: 'session/new', cwd: wslDollar }])

    const loadWsl = await runStart({
      cwd: wslLocalhost,
      resume: { sessionId: 'sess-prev', capabilities: { loadSession: true, resume: false } }
    })
    expect(loadWsl.spawnCwd).toBe(userProfile)
    expect(loadWsl.observedSessionRequests).toEqual([{ method: 'session/load', cwd: wslLocalhost }])

    const resumeWsl = await runStart({
      cwd: wslDollar,
      resume: { sessionId: 'sess-prev', capabilities: { loadSession: true, resume: true } }
    })
    expect(resumeWsl.spawnCwd).toBe(userProfile)
    expect(resumeWsl.observedSessionRequests).toEqual([
      { method: 'session/resume', cwd: wslDollar }
    ])

    // Non-WSL Windows workspace keeps its own cwd for both process spawn and ACP session/new.
    const localWin = await runStart({ cwd: 'C:\\work\\repo' })
    expect(localWin.spawnCwd).toBe('C:\\work\\repo')
    expect(localWin.observedSessionRequests).toEqual([
      { method: 'session/new', cwd: 'C:\\work\\repo' }
    ])
  })

  it('uses local Windows process cwd for conversation copy and version probes while keeping WSL UNC for session/fork', async () => {
    setPlatform('win32')
    const dataDirectory = await mkdtemp(join(tmpdir(), 'orca-agy-wsl-copy-'))
    folders.push(dataDirectory)
    const userProfile = await testWindowsProfileDir()
    const wslPath = '\\\\wsl.localhost\\Ubuntu\\home\\tester\\repo'

    const probedCwds: (string | undefined)[] = []
    await checkAcpLaunchVersion(
      ANTIGRAVITY_LAUNCH_SPEC,
      {
        command: 'C:\\Users\\tester\\AppData\\Local\\agy\\bin\\agy.exe',
        prefixArgs: [],
        cwd: wslPath,
        env: { USERPROFILE: userProfile }
      },
      true,
      async (input) => {
        probedCwds.push(input.cwd)
        return { version: '1.5.22' }
      }
    )
    expect(probedCwds).toEqual([userProfile])

    // Verify Orca-owned home spec inherits processCwd as well.
    const orcaHomeSpec = ANTIGRAVITY_LAUNCH_SPEC.hostBackend.otherSpecs[0]
    expect(
      await acpProcessCwd({
        spec: orcaHomeSpec,
        cwd: wslPath,
        env: { USERPROFILE: userProfile }
      })
    ).toBe(userProfile)

    const spawnedCwds: (string | undefined)[] = []
    const forkCwds: unknown[] = []
    const launch: AcpStructuredLaunch = {
      // Off Windows the fake profile is a relative path, so the store would write into the repo.
      spec: { ...ANTIGRAVITY_LAUNCH_SPEC, prepareCopyStore: undefined },
      command: 'C:\\Users\\tester\\AppData\\Local\\agy\\bin\\agy.exe',
      prefixArgs: [],
      args: ['acp'],
      cwd: wslPath,
      env: { USERPROFILE: userProfile },
      envToDelete: [],
      fullAccess: false,
      resume: null
    }

    const copied = await copyAcpConversation(
      {
        spec: { ...ANTIGRAVITY_LAUNCH_SPEC, minimumVersions: undefined },
        dataDirectory,
        readLaunch: async () => launch,
        connect: (processLaunch, connOptions) => {
          spawnedCwds.push(processLaunch.cwd)
          const child = new FakeAcpChild(processLaunch, connOptions)
          child.agent.on('initialize', (frame) =>
            child.agent.reply(frame, {
              protocolVersion: 1,
              agentCapabilities: { sessionCapabilities: { fork: {} } }
            })
          )
          child.agent.on('session/fork', (frame) => {
            forkCwds.push(readParamCwd(frame.params))
            child.agent.reply(frame, { sessionId: 'sess-forked' })
          })
          return child
        }
      },
      {
        identity: {
          sessionId: 'chat-1',
          workspaceId: 'w1',
          hostId: 'local',
          agent: 'antigravity',
          providerHandle: null
        },
        providerSessionId: 'sess-orig',
        accountHome: { variable: 'GEMINI_HOME', path: 'C:\\Users\\tester\\.gemini' }
      },
      { track: () => {} }
    )

    expect(copied.sessionId).toBe('sess-forked')
    expect(spawnedCwds).toEqual([userProfile])
    expect(forkCwds).toEqual([wslPath])
  })
})
