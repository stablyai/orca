import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { structuredAgentRuntimeMetadata } from '../../../../../../agent-session/installation/structured-agent-runtime-metadata'
import '../../../../../../orchestration/db/contract-constants'
import '../../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../../orchestration/db/attempt-outcome-projection'
import { createWorkerReleaseFixture } from '../../release/worker-release.test-fixture'
import { nameRefusingComputer, preflightWorkerAgentOnHost } from './worker-agent-host-preflight'

afterEach(() => {
  vi.restoreAllMocks()
})

it('refuses a worker whose agent its computer lacks before any terminal or Dispatch exists', async () => {
  const { db, runtime, activeRunId, call } = createWorkerReleaseFixture()
  vi.spyOn(runtime, 'showManagedTerminalWorkspace').mockResolvedValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker start reads only the workspace and repo ids.
    { id: 'repo::worktree', repoId: 'repo' } as never
  )
  // The host's detection answer: only Claude is installed there.
  vi.spyOn(runtime, 'detectProjectLaunchContext').mockResolvedValue({
    agents: ['claude'],
    workspaceKind: 'git-worktree',
    executionContext: { kind: 'ssh' }
  })
  const task = db.createTask({ spec: 'needs codex', runId: activeRunId })

  const refused = await call('orchestration.workerStart', {
    task: task.id,
    from: 'term_coord',
    agent: 'codex'
  }).catch((error: unknown) => error)

  expect(refused).toMatchObject({
    code: 'worker_agent_unavailable',
    message: expect.stringContaining("Codex isn't installed on this computer")
  })
  expect(runtime.createTerminal).not.toHaveBeenCalled()
  expect(
    db.db.prepare('SELECT count(*) AS n FROM dispatch_contexts WHERE task_id = ?').get(task.id)
  ).toEqual({ n: 0 })
  // A paired server's refusal names that server, as this Orca calls it.
  expect(nameRefusingComputer(refused, 'g16')).toMatchObject({
    message: expect.stringContaining("Codex isn't installed on g16")
  })
  db.close()
})

/** A host whose repo `repo` has Claude installed, and whose chat support for it is `support`. */
function repoHost(support: { supported: boolean; reason?: 'agent' }) {
  const asked: string[] = []
  const runtime = {
    getStructuredAgentSessionCreateSupport: async (place: string | { repo: string }) => {
      // A workspace about to be created has no worktree to ask about, only its repo.
      if (typeof place === 'string') {
        throw new Error(`asked about a worktree: ${place}`)
      }
      asked.push(place.repo)
      return support
    },
    detectProjectLaunchContext: async () => ({
      agents: ['claude' as const],
      workspaceKind: 'git-worktree' as const,
      executionContext: { kind: 'ssh' as const }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the preflight reads only these runtime methods.
  return { runtime: runtime as never, asked }
}

const DEFAULT_CHAT = {
  mode: 'structured' as const,
  preferred: 'structured' as const,
  reason: 'user_default' as const,
  detail: 'chat'
}

it("reads a new workspace's chat support from the repo it will be created in, before creating it", async () => {
  const { runtime, asked } = repoHost({ supported: false, reason: 'agent' })
  const mode = await preflightWorkerAgentOnHost({
    runtime,
    mode: DEFAULT_CHAT,
    agent: 'claude',
    creationTarget: { repoSelector: 'repo' }
  })
  expect(asked).toEqual(['repo'])
  // A CLI too old for chats falls back to a terminal before any workspace exists.
  expect(mode.mode).toBe('terminal')
})

it("refuses a new workspace's chat worker whose agent the repo's computer lacks", async () => {
  const { runtime } = repoHost({ supported: true })
  const refused = await preflightWorkerAgentOnHost({
    runtime,
    mode: DEFAULT_CHAT,
    agent: 'codex',
    creationTarget: { repoSelector: 'repo' }
  }).catch((error: unknown) => error)
  expect(refused).toMatchObject({ code: 'worker_agent_unavailable' })
})

it("starts a new workspace's chat worker in a repo pinned to a saved Claude account as a terminal", async () => {
  const { runtime } = repoHost({ supported: true })
  const showRepo = vi.fn(async () => ({
    id: 'repo',
    agentAccounts: { claude: { mode: 'account', accountId: 'acct-b' } }
  }))
  const receipt = await preflightWorkerAgentOnHost({
    runtime: Object.assign(runtime, { showRepo }),
    mode: DEFAULT_CHAT,
    agent: 'claude',
    creationTarget: { repoSelector: 'id:repo' }
  })
  expect(showRepo).toHaveBeenCalledWith('id:repo')
  expect(receipt).toMatchObject({
    mode: 'terminal',
    detail: expect.stringContaining('saved account')
  })
})

it('accepts a chat-only dsh install on the native host for structured workers while refusing terminal, WSL, and missing installs', async () => {
  const binDir = mkdtempSync(join(tmpdir(), 'orca-dsh-preflight-'))
  const emptyDir = mkdtempSync(join(tmpdir(), 'orca-dsh-empty-'))
  const binName = process.platform === 'win32' ? 'dsh.cmd' : 'dsh'
  const binPath = join(binDir, binName)
  writeFileSync(binPath, process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n')
  if (process.platform !== 'win32') {
    chmodSync(binPath, 0o755)
  }
  const localHost = (
    kind: 'local-host' | 'wsl',
    pathDir: string
  ): Parameters<typeof preflightWorkerAgentOnHost>[0]['runtime'] => ({
    getStructuredAgentSessionCreateSupport: async () => ({ supported: true }),
    detectProjectLaunchContext: async () => ({
      agents: [],
      workspaceKind: 'git-worktree',
      executionContext: {
        kind: 'host',
        projectRuntime:
          kind === 'local-host'
            ? {
                status: 'resolved',
                runtime: {
                  kind: 'local-host',
                  hostPlatform: process.platform,
                  projectId: 'repo',
                  reason: 'non-windows',
                  cacheKey: `repo:local-host:${process.platform}`
                }
              }
            : {
                status: 'resolved',
                runtime: {
                  kind: 'wsl',
                  hostPlatform: 'wsl',
                  projectId: 'repo',
                  distro: 'Ubuntu',
                  reason: 'project-override',
                  cacheKey: 'repo:wsl:Ubuntu'
                }
              }
      }
    }),
    requireStore: () => {
      const store = {
        getSettings: () => ({
          agentDefaultEnv: { dsh: { PATH: pathDir } },
          nativeChatInheritShellEnvironment: false,
          nativeChatShellEnvironmentVariables: []
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observeChatProgram reads only agentDefaultEnv and shell-env settings from the store.
      return store as never
    }
  })

  try {
    const structured = await preflightWorkerAgentOnHost({
      runtime: localHost('local-host', binDir),
      mode: DEFAULT_CHAT,
      agent: 'dsh',
      creationTarget: { repoSelector: 'repo' }
    })
    expect(structured.mode).toBe('structured')

    // Isolate the missing-program branch from any host-installed `/opt/homebrew/bin/dsh`.
    const dshProgram = structuredAgentRuntimeMetadata('dsh')?.chatProgram
    vi.spyOn(dshProgram!, 'resolve').mockResolvedValueOnce({
      command: 'dsh',
      prefixArgs: [],
      env: { PATH: emptyDir }
    })
    const missingRefused = await preflightWorkerAgentOnHost({
      runtime: localHost('local-host', emptyDir),
      mode: DEFAULT_CHAT,
      agent: 'dsh',
      creationTarget: { repoSelector: 'repo' }
    }).catch((error: unknown) => error)
    expect(missingRefused).toMatchObject({ code: 'worker_agent_unavailable' })

    const terminalRefused = await preflightWorkerAgentOnHost({
      runtime: localHost('local-host', binDir),
      mode: { ...DEFAULT_CHAT, mode: 'terminal', preferred: 'terminal' },
      agent: 'dsh',
      creationTarget: { repoSelector: 'repo' }
    }).catch((error: unknown) => error)
    expect(terminalRefused).toMatchObject({ code: 'worker_agent_unavailable' })

    const wslRefused = await preflightWorkerAgentOnHost({
      runtime: localHost('wsl', binDir),
      mode: DEFAULT_CHAT,
      agent: 'dsh',
      creationTarget: { repoSelector: 'repo' }
    }).catch((error: unknown) => error)
    expect(wslRefused).toMatchObject({ code: 'worker_agent_unavailable' })
  } finally {
    rmSync(binDir, { recursive: true, force: true })
    rmSync(emptyDir, { recursive: true, force: true })
  }
})
