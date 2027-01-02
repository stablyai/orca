import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CODEX_SHELL_FUNCTION_BINARY_ENV,
  CODEX_SHELL_FUNCTION_HELPER_NAME
} from '#shared/shell/launch/agents/codex-shell-function'
import {
  CODEX_FULL_PATH_SHELL_FUNCTION_DAEMON_PROTOCOL_VERSION,
  PREVIOUS_DAEMON_PROTOCOL_VERSIONS,
  PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import { DaemonClient } from '../../transport/client/daemon-client'
import { DaemonPtySpawnRequest, type DaemonPtySpawnContext } from './daemon-pty-spawn-request'

const originalPlatform = process.platform

function stubPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

afterEach(() => {
  stubPlatform(originalPlatform)
  vi.restoreAllMocks()
})

type CapturedCreateOrAttachPayload = {
  command?: string
  env?: Record<string, string>
}

function readCapturedPayload(value: unknown): CapturedCreateOrAttachPayload {
  if (typeof value !== 'object' || value === null) {
    return {}
  }
  const command =
    'command' in value && typeof value.command === 'string' ? value.command : undefined
  let env: Record<string, string> | undefined
  if ('env' in value && typeof value.env === 'object' && value.env !== null) {
    env = {}
    for (const [key, entry] of Object.entries(value.env)) {
      if (typeof entry === 'string') {
        env[key] = entry
      }
    }
  }
  return { command, env }
}

async function captureCreateOrAttachPayload(args: {
  protocolVersion: number
  command: string
  binary: string
  shellOverride?: string
}): Promise<CapturedCreateOrAttachPayload> {
  let captured: CapturedCreateOrAttachPayload | undefined
  const client = new DaemonClient({
    protocolVersion: args.protocolVersion,
    socketPath: '/tmp/orca-codex-protocol-test.sock',
    tokenPath: '/tmp/orca-codex-protocol-test.token'
  })
  vi.spyOn(client, 'request').mockImplementation(async (_method: string, payload?: unknown) => {
    captured = readCapturedPayload(payload)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mock daemon createOrAttach reply matches DaemonCreateOrAttachResult<T> for this test
    return { id: 'pty-1', pid: 1234, isNew: true } as never
  })
  const spawnRequest = new DaemonPtySpawnRequest({
    routing: { screenFirst: (_id, _conn, run) => run() },
    client,
    closure: { adoptionClosed: false },
    focusTracker: { trackCreateOrAttach: (_id, run) => run() }
  })
  const opts = {
    cols: 80,
    rows: 24,
    cwd: '/tmp',
    command: args.command,
    launchAgent: 'codex' as const,
    shellOverride: args.shellOverride,
    isNewSession: true,
    env: { [CODEX_SHELL_FUNCTION_BINARY_ENV]: args.binary },
    envToDelete: []
  }
  const context: DaemonPtySpawnContext = {
    minted: true,
    opts,
    operation: {
      exitsBySessionId: new Map(),
      ignoredExitIncarnationIds: new Set(),
      ignoreNextExit: false
    },
    historyRecovery: {
      freeze: null,
      unreadableSessionId: null,
      damaged: false,
      identityChanged: false
    },
    requestedSessionId: 'pty-1',
    attachOnly: false,
    emulateLegacyAttachOnly: false,
    sessionId: 'pty-1',
    wslDistro: undefined,
    restoreInfo: null,
    runningShellHistory: null,
    restoreSkippedForLiveSession: false,
    effectiveCwd: '/tmp',
    effectiveCols: 80,
    effectiveRows: 24,
    prepareShell: () => ({ opts, shellReadySupported: true }),
    shellReadyTimeoutMs: undefined,
    historySeedSegments: null,
    detectColdRestore: async () => null
  }
  await spawnRequest.createOrAttachSpawn(context, null)
  expect(captured).toBeDefined()
  return captured!
}

describe('DaemonPtySpawnRequest older draining daemon Codex compatibility', () => {
  it('bumps PROTOCOL_VERSION by two while keeping v77 adoptable', () => {
    expect(PROTOCOL_VERSION).toBe(79)
    expect(CODEX_FULL_PATH_SHELL_FUNCTION_DAEMON_PROTOCOL_VERSION).toBe(79)
    expect(PREVIOUS_DAEMON_PROTOCOL_VERSIONS).toContain(77)
  })

  it('restores the literal full path and strips ORCA_CODEX_BINARY for an older v77 daemon', async () => {
    stubPlatform('darwin')
    const legacyPosix = await captureCreateOrAttachPayload({
      protocolVersion: 77,
      command: `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`,
      binary: '/opt/my codex/codex'
    })
    expect(legacyPosix.command).toBe("'/opt/my codex/codex' --profile work")
    expect(legacyPosix.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBeUndefined()

    const currentPosix = await captureCreateOrAttachPayload({
      protocolVersion: CODEX_FULL_PATH_SHELL_FUNCTION_DAEMON_PROTOCOL_VERSION,
      command: `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`,
      binary: '/opt/my codex/codex'
    })
    expect(currentPosix.command).toBe(`${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`)
    expect(currentPosix.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBe('/opt/my codex/codex')

    stubPlatform('win32')
    const legacyWindows = await captureCreateOrAttachPayload({
      protocolVersion: 77,
      command: `${CODEX_SHELL_FUNCTION_HELPER_NAME} --profile work`,
      binary: 'C:\\Program Files\\Codex\\codex.exe',
      shellOverride: 'powershell.exe'
    })
    expect(legacyWindows.command).toBe("& 'C:\\Program Files\\Codex\\codex.exe' --profile work")
    expect(legacyWindows.env?.[CODEX_SHELL_FUNCTION_BINARY_ENV]).toBeUndefined()
  })
})
