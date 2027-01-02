import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { syncCustomAcpAgents } from '../../../../../../../acp/launch/custom-acp-launch-registry'
import type * as StructuredAgentShellEnvironment from '../../../../../../agent-session/environment/structured-agent-shell-environment'
import { partialRuntimeStore } from '../../../../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { createWorkerLaunchReceipt } from './worker-launch-preferences'
import { preflightWorkerLaunchMode, WORKER_AGENT_UNAVAILABLE } from './worker-agent-host-preflight'

const shellState = vi.hoisted(
  (): { pathEnv: string; onRefresh: ((askedAt: number) => void) | null } => ({
    pathEnv: '',
    onRefresh: null
  })
)

vi.mock(
  '../../../../../../agent-session/environment/structured-agent-shell-environment',
  async (importOriginal) => {
    const actual = await importOriginal<typeof StructuredAgentShellEnvironment>()
    return {
      ...actual,
      hostShellEnvironment: async () => {
        const env: NodeJS.ProcessEnv = { ...process.env }
        delete env.PATH
        delete env.Path
        env[process.platform === 'win32' ? 'Path' : 'PATH'] = shellState.pathEnv
        return env
      },
      refreshHostAgentBaseEnvironmentAfterMiss: async (askedAt: number) => {
        shellState.onRefresh?.(askedAt)
      }
    }
  }
)

function createExecutable(dir: string, baseName: string): string {
  const fileName = process.platform === 'win32' ? `${baseName}.cmd` : baseName
  const filePath = join(dir, fileName)
  writeFileSync(
    filePath,
    process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\nexit 0\n',
    'utf8'
  )
  if (process.platform !== 'win32') {
    chmodSync(filePath, 0o755)
  }
  return baseName
}

function createPreflightRuntime(): OrcaRuntimeService {
  const runtime = new OrcaRuntimeService(partialRuntimeStore())
  vi.spyOn(runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
    supported: true
  })
  return runtime
}

describe('preflightWorkerLaunchMode custom ACP availability', () => {
  const dirs: string[] = []

  afterEach(() => {
    syncCustomAcpAgents([])
    shellState.pathEnv = ''
    shellState.onRefresh = null
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function tempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  function runPreflight(agent: string, workspacePath: string) {
    return preflightWorkerLaunchMode({
      runtime: createPreflightRuntime(),
      mode: { mode: 'structured', preferred: 'structured', reason: 'requested', detail: 'chat' },
      agent: undefined,
      params: { from: 'term_coord', spec: 'Do work', agent },
      resolvedWorktree: { id: 'wt_1', repoId: 'repo_1', path: workspacePath },
      chat: null,
      resolvedLaunch: {
        launch: {
          customAcpAgent: agent,
          preferences: undefined,
          receipt: createWorkerLaunchReceipt({ agent })
        }
      }
    })
  }

  it('refreshes the cached shell PATH on miss so a newly installed custom ACP program starts', async () => {
    const emptyBin = tempDir('orca-acp-empty-')
    const installedBin = tempDir('orca-acp-bin-')
    const workspace = tempDir('orca-acp-ws-')
    const command = createExecutable(installedBin, 'sta43146-late-acp')
    syncCustomAcpAgents([{ id: 'late-path-acp', name: 'Late PATH ACP', command, args: [] }])

    const fixedNow = 1_700_000_000_000
    vi.spyOn(Date, 'now').mockReturnValue(fixedNow)
    let refreshedAt: number | undefined
    shellState.pathEnv = emptyBin
    shellState.onRefresh = (askedAt) => {
      refreshedAt = askedAt
      shellState.pathEnv = installedBin
    }

    const result = await runPreflight('late-path-acp', workspace)
    expect(result.mode.mode).toBe('structured')
    expect(result.launch.customAcpAgent).toBe('late-path-acp')
    expect(refreshedAt).toBe(fixedNow)
  })

  it('skips refreshing the shell PATH when the custom ACP program is already on cached PATH', async () => {
    const installedBin = tempDir('orca-acp-hit-')
    const workspace = tempDir('orca-acp-ws-hit-')
    const command = createExecutable(installedBin, 'sta43146-hit-acp')
    syncCustomAcpAgents([{ id: 'cached-hit-acp', name: 'Cached Hit ACP', command, args: [] }])

    shellState.pathEnv = installedBin
    shellState.onRefresh = () => {
      throw new Error('should not refresh shell environment on cached PATH hit')
    }

    const result = await runPreflight('cached-hit-acp', workspace)
    expect(result.mode.mode).toBe('structured')
  })

  it('skips refreshing the shell PATH for a missing explicit path with a separator', async () => {
    const emptyBin = tempDir('orca-acp-explicit-missing-')
    const workspace = tempDir('orca-acp-ws-explicit-')
    syncCustomAcpAgents([
      {
        id: 'explicit-missing-acp',
        name: 'Explicit Missing ACP',
        command: join(emptyBin, 'missing-binary'),
        args: []
      }
    ])

    shellState.pathEnv = emptyBin
    shellState.onRefresh = () => {
      throw new Error('should not refresh shell environment for an explicit missing path')
    }

    await expect(runPreflight('explicit-missing-acp', workspace)).rejects.toMatchObject({
      code: WORKER_AGENT_UNAVAILABLE,
      data: { effectsApplied: false, agent: 'explicit-missing-acp', reason: 'not_installed' }
    })
  })

  it('still refuses when the custom ACP program remains absent after refreshing PATH', async () => {
    const emptyBin = tempDir('orca-acp-still-missing-')
    const workspace = tempDir('orca-acp-ws-missing-')
    syncCustomAcpAgents([
      {
        id: 'missing-acp',
        name: 'Missing ACP',
        command: 'sta43146-nonexistent-acp-bin',
        args: []
      }
    ])

    shellState.pathEnv = emptyBin
    shellState.onRefresh = () => {
      shellState.pathEnv = emptyBin
    }

    await expect(runPreflight('missing-acp', workspace)).rejects.toMatchObject({
      code: WORKER_AGENT_UNAVAILABLE,
      data: { effectsApplied: false, agent: 'missing-acp', reason: 'not_installed' }
    })
  })
})
