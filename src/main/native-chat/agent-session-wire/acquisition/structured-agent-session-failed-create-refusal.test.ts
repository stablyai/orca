import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  failedAcquisitionRefusal,
  failedAcquisitionSettlement
} from './structured-agent-session-failed-create-refusal'
import { KeptProviderRelayPreSpawnRefusalError } from '../../../provider-relay/provider-relay-kept-rebind'
import { AgentSessionAcquisitionExitUnprovenError } from './structured-agent-session-acquisition-errors'
import { reportProviderLaunchFailure } from '../../../provider-process/provider-launch-failure'
import { claudeStreamJsonExitError } from '../../../claude/sdk-transport/claude-stream-json-exit-error'
import { claudeAcquisitionCleanupError } from '../../../claude/structured/lifecycle/claude-structured-session-close'
import type { ClaudeStreamJsonConnection } from '../../../claude/claude-stream-json-connection'

const wording = { record: null, newSession: false }

/** A Claude connection whose spawn failed before any process existed. */
const processlessConnection: ClaudeStreamJsonConnection = {
  pid: undefined,
  closed: true,
  exitVerdict: { root: 'exited', tree: 'exited', processless: true },
  send: async () => {},
  close: async () => true,
  interrupt: async () => undefined,
  cancelAsyncMessage: async () => false,
  setModel: async () => {},
  setPermissionMode: async () => {},
  applyFlagSettings: async () => {},
  stopTask: async () => {},
  backgroundTask: async () => false,
  supportedModels: async () => [],
  mcpServerStatus: async () => [],
  initializationResult: async () => ({}),
  getSettings: async () => ({}),
  getContextUsage: async () => ({}),
  renameSession: async () => {}
}

/** The acquisition error a processless Claude start reports after its spawn's ENOENT. */
async function processlessClaudeStartError(
  spawnPath: string,
  launch: { cwd: string; command: string }
) {
  const spawnError = Object.assign(new Error(`spawn ${spawnPath} ENOENT`), {
    code: 'ENOENT',
    path: spawnPath
  })
  const launchFailure = await reportProviderLaunchFailure(spawnError, launch, () => {})
  return claudeAcquisitionCleanupError(
    processlessConnection,
    claudeStreamJsonExitError('', null, launchFailure)
  )
}

describe('failed processless start', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-failed-create-refusal-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  // #61002: a renamed folder fails the spawn before any process exists, so the start is processless.
  it('names a missing launch folder', async () => {
    const error = await processlessClaudeStartError('/app/orca-provider-exec', {
      cwd: join(root, 'renamed-away'),
      command: '/app/claude'
    })

    const settled = failedAcquisitionSettlement(error, wording)
    expect(settled.exitProof).toBe('processless')
    expect(settled.outcome.details).toEqual({ reason: 'launchFolderMissing' })
    expect(failedAcquisitionRefusal(error, wording)?.refusal.details).toEqual({
      reason: 'launchFolderMissing'
    })
  })

  it('names a missing CLI', async () => {
    const command = join(root, 'claude')
    const error = await processlessClaudeStartError(command, { cwd: root, command })

    const settled = failedAcquisitionSettlement(error, wording)
    expect(settled.exitProof).toBe('processless')
    expect(settled.outcome.details).toEqual({ reason: 'cliMissing' })
    expect(failedAcquisitionRefusal(error, wording)?.refusal.details).toEqual({
      reason: 'cliMissing'
    })
  })
})

describe('launch-barrier pre-spawn refusal classification', () => {
  it('classifies the typed refusal and its ordinary exit-unproven wrapper as relay-pre-spawn', () => {
    const typed = new KeptProviderRelayPreSpawnRefusalError('chat-1')
    expect(failedAcquisitionSettlement(typed, wording).exitProof).toBe('relay-pre-spawn')
    expect(
      failedAcquisitionSettlement(new AgentSessionAcquisitionExitUnprovenError(typed), wording)
        .exitProof
    ).toBe('relay-pre-spawn')
  })

  it('does not promote an AggregateError reporting cleanup failure to relay-pre-spawn', () => {
    const typed = new KeptProviderRelayPreSpawnRefusalError('chat-1')
    const cleanupFailed = new AgentSessionAcquisitionExitUnprovenError(
      new AggregateError(
        [typed, new Error('release failed')],
        'agent session acquisition cleanup failed'
      )
    )
    expect(failedAcquisitionSettlement(cleanupFailed, wording).exitProof).toBe('unproven')
  })
})
