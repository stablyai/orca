// Guards STA-25020 (#61148): Claude Code starts with Orca MCP servers must not wait on
// mcp-needs-auth-cache.json I/O, must not spawn a cold WSL home probe, and must coalesce bursts
// and skip rereading unchanged cache files under one profile.
import type * as FsPromises from 'node:fs/promises'
import type * as LaunchFiles from '../../mcp-servers/terminal/terminal-mcp-launch-files'
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../shared/agent-accounts/claude/claude-profile-routing'
import { useBotToolCredentialsRoot } from '../../bots/bot-tool-credentials'
import { changeBotToolEntries } from '../../bots/bot-tools-file'
import { withTerminalMcpServers } from '../../mcp-servers/terminal/terminal-mcp-launch'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { createClaudeStructuredLaunchResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition.test-support'
import { clearWslHomeCache } from '../../wsl/discovery/wsl-home-cache'
import { forgetClaudeNeedsAuth } from './claude-needs-auth-cache'

type ProbeState = {
  lstatCount: number
  readFileCount: number
  wslHomeProbes: number
  gate: Promise<void> | null
  onGateReached: (() => void) | null
}

const probeState = vi.hoisted((): ProbeState => ({
  lstatCount: 0,
  readFileCount: 0,
  wslHomeProbes: 0,
  gate: null,
  onGateReached: null
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>()
  return {
    ...real,
    lstat: async (...args: Parameters<typeof real.lstat>) => {
      if (String(args[0]).endsWith('mcp-needs-auth-cache.json')) {
        probeState.lstatCount += 1
        if (probeState.gate) {
          probeState.onGateReached?.()
          await probeState.gate
        }
      }
      return real.lstat(...args)
    },
    readFile: async (...args: Parameters<typeof real.readFile>) => {
      if (String(args[0]).endsWith('mcp-needs-auth-cache.json')) {
        probeState.readFileCount += 1
      }
      return real.readFile(...args)
    }
  }
})

vi.mock('../../wsl/discovery/wsl-home-probe', () => ({
  getWslHomeAsync: async () => {
    probeState.wslHomeProbes += 1
    return null
  }
}))

vi.mock('../../mcp-servers/terminal/terminal-mcp-launch-files', async (importOriginal) => {
  const real = await importOriginal<typeof LaunchFiles>()
  return {
    ...real,
    wslGuestDrivePath: (distro: string | null, path: string) =>
      real.wslGuestDrivePath(distro, path) ?? `/mnt/c/orca-test/${path.split(/[\\/]/).pop()}`
  }
})

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const relay = { grant: async () => ({ origin: 'http://127.0.0.1:4100', token: 'relay-token' }) }
let releasePendingGate: (() => void) | null = null

// Holds every needs-auth cache lstat until released. `reached` resolves once the launch's background
// prune is parked on the gate, so tests prove ordering with promises rather than wall-clock waits.
function holdNeedsAuthCacheIo(): { reached: Promise<void>; release: () => void } {
  let release!: () => void
  probeState.gate = new Promise<void>((resolve) => {
    release = resolve
  })
  releasePendingGate = release
  const reached = new Promise<void>((resolve) => {
    probeState.onGateReached = resolve
  })
  return { reached, release }
}

async function hostFolderWithCloudflare(): Promise<string> {
  const hostFolder = tempDir('claude-needs-auth-host-')
  await changeBotToolEntries(hostFolder, () => [
    {
      server: { name: 'cloudflare', url: 'https://cloudflare.example.test/mcp' },
      extras: { id: 'id-cf-1' }
    }
  ])
  return hostFolder
}

// The launch scheduled the prune (it is parked on the gate); release it, then join the per-dir queue
// so the assertion runs after that prune finishes instead of polling against a timeout.
async function expectLaunchPruneCompletes(
  cacheIo: { reached: Promise<void>; release: () => void },
  claudeDir: string,
  cacheFile: string
): Promise<void> {
  await cacheIo.reached
  cacheIo.release()
  await forgetClaudeNeedsAuth(claudeDir, ['cloudflare'])
  expect(JSON.parse(readFileSync(cacheFile, 'utf8'))).toEqual({ unrelated: { timestamp: 2 } })
}

beforeEach(() => {
  useBotToolCredentialsRoot(tempDir('terminal-tool-credentials-'))
  probeState.lstatCount = 0
  probeState.readFileCount = 0
  probeState.wslHomeProbes = 0
  probeState.gate = null
  probeState.onGateReached = null
  clearWslHomeCache()
  const userData = tempDir('claude-needs-auth-perf-userdata-')
  const launcher = join(tempDir('claude-needs-auth-perf-cli-'), 'orca')
  writeFileSync(launcher, '#!/bin/sh\n')
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => true,
    getCliLauncherPath: () => launcher,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
})

afterEach(() => {
  useBotToolCredentialsRoot(null)
  probeState.gate = null
  probeState.onGateReached = null
  releasePendingGate?.()
  releasePendingGate = null
  clearWslHomeCache()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('STA-25020: Claude needs-auth cache launch performance', () => {
  it('coalesces 100 concurrent prunes and skips rereading an unchanged cache across 100 sequential calls', async () => {
    const dir = tempDir('claude-needs-auth-burst-')
    const file = join(dir, 'mcp-needs-auth-cache.json')
    writeFileSync(file, JSON.stringify({ unrelated: { timestamp: 1 } }))
    const oldTime = new Date(1_700_000_000_000)
    utimesSync(file, oldTime, oldTime)

    await Promise.all(Array.from({ length: 100 }, () => forgetClaudeNeedsAuth(dir, ['cloudflare'])))
    expect(probeState.lstatCount).toBe(1)
    expect(probeState.readFileCount).toBe(1)

    for (let i = 0; i < 100; i += 1) {
      await forgetClaudeNeedsAuth(dir, ['cloudflare'])
    }
    expect(probeState.readFileCount).toBe(1)
  })

  it('does not wait on needs-auth cache I/O during terminal Claude launch', async () => {
    const hostFolder = await hostFolderWithCloudflare()
    const claudeDir = tempDir('claude-needs-auth-dir-')
    const cacheFile = join(claudeDir, 'mcp-needs-auth-cache.json')
    writeFileSync(
      cacheFile,
      JSON.stringify({ cloudflare: { timestamp: 1 }, unrelated: { timestamp: 2 } })
    )

    const cacheIo = holdNeedsAuthCacheIo()

    // The cache I/O stays blocked for this whole await; a launch that waited on it would never resolve.
    const launched = await withTerminalMcpServers(
      {
        launchAgent: 'claude',
        command: 'claude',
        env: { PATH: '/usr/bin:/bin', CLAUDE_CONFIG_DIR: claudeDir },
        envToDelete: [CLAUDE_PROFILE_POINTER_ENV, CLAUDE_USER_CONFIG_DIR_ENV],
        shell: 'posix',
        cwd: undefined,
        worktreeId: 'repo-1::/r',
        connectionId: undefined,
        isFreshLaunch: true,
        codexHome: null
      },
      { relay, hostFolder }
    )
    expect(launched.command).toContain('--mcp-config=')
    expect(launched.pane?.launchFile).toMatch(/^claude-[0-9a-f]+\.json$/)

    await expectLaunchPruneCompletes(cacheIo, claudeDir, cacheFile)
  })

  it('never probes a cold WSL home during terminal Claude launch', async () => {
    const hostFolder = await hostFolderWithCloudflare()
    const wslResult = await withTerminalMcpServers(
      {
        launchAgent: 'claude',
        command: 'claude',
        env: { PATH: '/usr/bin:/bin' },
        envToDelete: [],
        shell: 'posix',
        cwd: undefined,
        worktreeId: 'repo-1::/r',
        connectionId: undefined,
        isFreshLaunch: true,
        wsl: { distro: 'Ubuntu' },
        codexHome: null
      },
      { relay, hostFolder }
    )
    expect(wslResult.command).toMatch(/^claude '--mcp-config=\/mnt\/.+\/claude-[0-9a-f]+\.json'$/)
    expect(probeState.wslHomeProbes).toBe(0)
  })

  it('does not wait on needs-auth cache I/O during structured Claude launch', async () => {
    const claudeDir = tempDir('claude-structured-dir-')
    const cacheFile = join(claudeDir, 'mcp-needs-auth-cache.json')
    writeFileSync(
      cacheFile,
      JSON.stringify({ cloudflare: { timestamp: 1 }, unrelated: { timestamp: 2 } })
    )

    const cacheIo = holdNeedsAuthCacheIo()

    const record = agentSessionRecordFixture({
      sessionId: 'sess-perf-1',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: claudeDir }
    })
    const tools = await SessionMcpTools.for(
      relay,
      { bot: null, agent: 'claude' },
      {
        host: {
          folder: claudeDir,
          servers: [{ name: 'cloudflare', url: 'https://cloudflare.example.test/mcp' }]
        }
      }
    )
    const resolveLaunch = createClaudeStructuredLaunchResolver({
      store: {
        getRecord: () => record,
        pinLaunchDirectory: async () => record
      },
      resolveWorkspacePath: async () => claudeDir,
      resolveInheritedEnv: async () => ({ PATH: '/usr/bin:/bin' }),
      resolveEnv: () => ({ CLAUDE_CONFIG_DIR: claudeDir }),
      resolveToolServers: async () => tools,
      resolveLaunchArgs: () => [],
      resolveCommand: async () => ({ command: '/usr/bin/claude', prefixArgs: [] }),
      resolveAuthPolicy: () => ({ account: 'system' })
    })

    // The cache I/O stays blocked for this whole await; a launch that waited on it would never resolve.
    await resolveLaunch({
      identity: {
        sessionId: 'sess-perf-1',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      }
    })

    await expectLaunchPruneCompletes(cacheIo, claudeDir, cacheFile)
  })
})
