import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import { AcpAgentConnection } from '../process/acp-agent-connection'
import { AcpSharedServerPool } from '../shared-server/acp-shared-server-pool'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'
import { rethrowAfterAgentSessionAcquisitionCleanup } from '../../native-chat/agent-session-wire/termination/structured-agent-session-provider-exit-proof'
import {
  failedAcquisitionRefusal,
  failedAcquisitionSettlement
} from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-failed-create-refusal'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'

const wording = { record: null, newSession: false }

const noopEvents: StructuredAgentSessionEventSink = {
  appendItem: () => ({ accepted: true }),
  appendTombstone: () => ({ accepted: true }),
  tryAppendTransition: () => ({ accepted: true }),
  publish: () => {},
  observeRootExit: () => {}
}

async function acquireSharedAcpStart(input: {
  cwd: string
  dataDirectory: string
}): Promise<unknown> {
  const spec = { ...CURSOR_LAUNCH_SPEC, sharedServer: true as const }
  const pool = new AcpSharedServerPool()
  const resolveLaunch = async () => ({
    spec,
    command: process.execPath,
    prefixArgs: [],
    args: ['--version'],
    cwd: input.cwd,
    env: {},
    envToDelete: [],
    fullAccess: false,
    resume: null
  })
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    dataDirectory: input.dataDirectory,
    resolveLaunch,
    readLaunch: resolveLaunch,
    connect: (launch, options) => new AcpAgentConnection(launch, options),
    sharedServerPool: pool
  })
  try {
    await adapter.acquire({
      identity: {
        sessionId: 'acp-shared-missing-folder',
        workspaceId: 'repo::/missing',
        hostId: LOCAL_EXECUTION_HOST_ID,
        agent: 'cursor',
        providerHandle: null
      },
      fence: 1,
      spawnToken: 'spawn-token-1',
      events: noopEvents
    })
    throw new Error('expected shared ACP acquire to fail')
  } catch (error) {
    try {
      return await rethrowAfterAgentSessionAcquisitionCleanup(
        adapter,
        'acp-shared-missing-folder',
        error
      )
    } catch (settledError) {
      return settledError
    }
  } finally {
    await pool.closeAll()
  }
}

describe('ACP shared server missing launch folder', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-acp-shared-folder-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('refuses with launchFolderMissing when the chat folder does not exist', async () => {
    const error = await acquireSharedAcpStart({
      cwd: join(root, 'unmounted-or-deleted'),
      dataDirectory: root
    })

    const settled = failedAcquisitionSettlement(error, wording)
    expect(settled.exitProof).toBe('processless')
    expect(settled.outcome.details).toEqual({ reason: 'launchFolderMissing' })
    expect(failedAcquisitionRefusal(error, wording)?.refusal.details).toEqual({
      reason: 'launchFolderMissing'
    })
  })

  it('refuses with launchFolderMissing when the chat folder path is a file', async () => {
    const notADir = join(root, 'regular-file')
    await writeFile(notADir, 'x')

    const error = await acquireSharedAcpStart({
      cwd: notADir,
      dataDirectory: root
    })

    const settled = failedAcquisitionSettlement(error, wording)
    expect(settled.exitProof).toBe('processless')
    expect(settled.outcome.details).toEqual({ reason: 'launchFolderMissing' })
    expect(failedAcquisitionRefusal(error, wording)?.refusal.details).toEqual({
      reason: 'launchFolderMissing'
    })
  })
})
