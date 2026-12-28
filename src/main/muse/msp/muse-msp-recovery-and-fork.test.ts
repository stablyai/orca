// Wire-boundary tests for Muse MSP checkpoint fork guards, lost-session warnings, and pre-dispatch attachment rejection.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isAgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleKey } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { AgentConversationCopyError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import { recordAgentSessionProviderHandle } from '../../runtime/agent-session/ownership/agent-session-provider-handle-transition'
import { StdioMspConnection } from './msp-connection'
import { museMspLaunchPart } from './msp-launch'
import { MuseMspSessionAdapter } from './msp-session-adapter'
import {
  acquireAndOpen,
  createFakeMuseHarness,
  createFakeMuseSessionRecord,
  FAKE_MUSE_SERVER_SCRIPT,
  IDENTITY
} from './muse-msp-test-harness'

async function resolveLaunchForRecord(
  record: ReturnType<typeof createFakeMuseSessionRecord>,
  hasProviderTurn: (sessionId: string, nativeId: string, sinceFence?: number) => Promise<boolean>
) {
  const part = museMspLaunchPart({
    probeVersion: async () => ({ version: '1.4.25' }),
    savedSession: { hasProviderTurn }
  })
  return part({
    record,
    launchDirectory: async () => process.cwd(),
    environment: async () => ({ HOME: '/nonexistent', PATH: '' }),
    commandSettings: () => ({}),
    visuals: async () => null,
    linkedSkills: async () => NO_LINKED_SKILLS,
    instructions: async () => null,
    toolServers: async () => SessionMcpTools.none,
    readOnly: null,
    toolFree: false
  })
}

describe('Muse MSP fork guards, lost-session warnings, and attachment rejection', () => {
  it('refuses a checkpoint fork without a turnId before spawning or calling session/fork', async () => {
    const h = createFakeMuseHarness('controls')
    const launches: string[][] = []
    const adapter = new MuseMspSessionAdapter({
      resolveLaunch: async () => h.launch,
      resolveEnvironment: async () => h.launch.env,
      openConnection: (launch, handlers) => {
        launches.push([...launch.args])
        return new StdioMspConnection(
          {
            command: process.execPath,
            args: ['-e', FAKE_MUSE_SERVER_SCRIPT],
            cwd: process.cwd(),
            env: h.launch.env
          },
          handlers
        )
      },
      onLifecycle: () => {},
      logger: { warn: () => {}, error: () => {} }
    })

    for (const checkpoint of [
      { selectedItemId: 'legacy:muse:muse-s1:m1', settled: true },
      { selectedItemId: 'legacy:muse:muse-s1:m1', settled: true, turnId: '   ' }
    ]) {
      let caught: unknown
      try {
        await adapter.copyConversation!({
          identity: IDENTITY,
          providerSessionId: 'muse-s1',
          accountHome: { variable: 'XDG_DATA_HOME', path: '/tmp/a' },
          checkpoint
        })
      } catch (error) {
        caught = error
      }
      expect(isAgentSessionRefusalError(caught)).toBe(true)
      if (isAgentSessionRefusalError(caught)) {
        expect(caught.refusal).toMatchObject({
          code: 'agent_session_operation_invalid',
          details: { reason: 'savedConversationMissing' },
          createAttemptRefusedBeforeCommit: true
        })
        expect(caught.cause).toBeInstanceOf(AgentConversationCopyError)
      }
    }
    expect(launches).toEqual([])
  })

  it('emits sessionNotRestored on lost sessions with turns, supersedes unsaved sessions silently, and carries prior lossKeys', async () => {
    const missingLink = {
      linkId: 'muse-msp-missing-1',
      handle: { transport: 'muse-msp' as const, agent: 'muse' as const, nativeId: 'muse-missing' },
      origin: 'created' as const,
      mintedAtFence: 1,
      observedAt: 100
    }
    const lostKey = agentSessionProviderHandleKey(missingLink.handle)
    const missingRecord = {
      ...createFakeMuseSessionRecord(IDENTITY.sessionId),
      providerHandleChain: [missingLink],
      lease: {
        ...createFakeMuseSessionRecord(IDENTITY.sessionId).lease,
        runtimeFence: 2,
        provenHandleLinkId: missingLink.linkId
      }
    }

    // Case 1: previous session had turns -> passes mintedAtFence as sinceFence, sets replaces: restore-failed + warning row.
    const turnChecks: { sessionId: string; nativeId: string; sinceFence?: number }[] = []
    const withTurnsLaunch = await resolveLaunchForRecord(
      missingRecord,
      async (sessionId, nativeId, sinceFence) => {
        turnChecks.push({ sessionId, nativeId, sinceFence })
        return true
      }
    )
    const lostHarness = createFakeMuseHarness('core', {
      previous: withTurnsLaunch.launch.previous,
      lossKeys: withTurnsLaunch.launch.lossKeys,
      mayBeUnsaved: withTurnsLaunch.launch.mayBeUnsaved,
      resumeSessionId: withTurnsLaunch.launch.resumeSessionId,
      resumeCursor: withTurnsLaunch.launch.resumeCursor,
      env: {
        ...process.env,
        FAKE_MUSE_SCENARIO: 'core',
        FAKE_MUSE_START_SESSION_ID: 'muse-fresh-2'
      }
    })
    let replacedRecord: AgentSessionRecord = missingRecord
    try {
      const acq = await lostHarness.adapter.acquire({
        identity: IDENTITY,
        fence: 2,
        spawnToken: 'spawn-lost',
        permissionMode: 'ask',
        events: lostHarness.events
      })
      const opened = await lostHarness.adapter.open!({
        sessionId: IDENTITY.sessionId,
        fence: 2,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: AbortSignal.timeout(5_000)
      })
      expect(turnChecks).toEqual([
        { sessionId: IDENTITY.sessionId, nativeId: 'muse-missing', sinceFence: 1 }
      ])
      expect(opened.link?.replaces?.reason).toBe('restore-failed')
      const lossSteps = lostHarness.transitions.flatMap((t) =>
        t.steps.filter(
          (step) => step.kind === 'item' && step.resolution.kind === 'acp-loss-warning'
        )
      )
      expect(lossSteps).toHaveLength(1)
      expect(lossSteps[0]?.kind === 'item' && lossSteps[0].resolution).toMatchObject({
        kind: 'acp-loss-warning',
        identity: {
          recordId: expect.stringContaining(encodeURIComponent(`session-not-restored:${lostKey}`))
        },
        body: { kind: 'status', tone: 'warning', failure: { kind: 'sessionNotRestored' } }
      })
      replacedRecord = recordAgentSessionProviderHandle({
        record: missingRecord,
        fence: 2,
        link: opened.link!,
        now: 250
      })
    } finally {
      await lostHarness.adapter.closeAll()
    }

    // Case 2: previous created session had zero turns -> supersedesKey, no replaces, no warning row.
    const unsavedLaunch = await resolveLaunchForRecord(missingRecord, async () => false)
    const unsavedHarness = createFakeMuseHarness('core', {
      previous: unsavedLaunch.launch.previous,
      lossKeys: unsavedLaunch.launch.lossKeys,
      mayBeUnsaved: unsavedLaunch.launch.mayBeUnsaved,
      resumeSessionId: unsavedLaunch.launch.resumeSessionId,
      resumeCursor: unsavedLaunch.launch.resumeCursor,
      env: {
        ...process.env,
        FAKE_MUSE_SCENARIO: 'core',
        FAKE_MUSE_START_SESSION_ID: 'muse-fresh-3'
      }
    })
    try {
      const acq = await unsavedHarness.adapter.acquire({
        identity: IDENTITY,
        fence: 2,
        spawnToken: 'spawn-unsaved',
        permissionMode: 'ask',
        events: unsavedHarness.events
      })
      const opened = await unsavedHarness.adapter.open!({
        sessionId: IDENTITY.sessionId,
        fence: 2,
        acquisitionGeneration: acq.acquisitionGeneration,
        signal: AbortSignal.timeout(5_000)
      })
      expect(opened.link?.supersedesKey).toBe(lostKey)
      expect(opened.link?.replaces).toBeUndefined()
      const lossSteps = unsavedHarness.transitions.flatMap((t) =>
        t.steps.filter(
          (step) => step.kind === 'item' && step.resolution.kind === 'acp-loss-warning'
        )
      )
      expect(lossSteps).toHaveLength(0)
      const superseded = recordAgentSessionProviderHandle({
        record: missingRecord,
        fence: 2,
        link: opened.link!,
        now: 260
      })
      expect(superseded.providerHandleChain).toHaveLength(1)
      expect(superseded.providerHandleChain[0]?.handle.nativeId).toBe('muse-fresh-3')
    } finally {
      await unsavedHarness.adapter.closeAll()
    }

    // Case 3: subsequent reopen reads prior restore-failed lossKeys via museMspLaunchPart.
    const reopenLaunch = await resolveLaunchForRecord(replacedRecord, async () => true)
    expect(reopenLaunch.launch.lossKeys).toEqual([
      expect.objectContaining({ key: lostKey, reason: 'restore-failed' })
    ])
    const reopenHarness = createFakeMuseHarness('core', {
      previous: reopenLaunch.launch.previous,
      lossKeys: reopenLaunch.launch.lossKeys,
      mayBeUnsaved: reopenLaunch.launch.mayBeUnsaved,
      resumeSessionId: reopenLaunch.launch.resumeSessionId,
      resumeCursor: reopenLaunch.launch.resumeCursor
    })
    try {
      await acquireAndOpen(reopenHarness)
      const carriedSteps = reopenHarness.transitions.flatMap((t) =>
        t.steps.filter(
          (step) => step.kind === 'item' && step.resolution.kind === 'acp-loss-warning'
        )
      )
      expect(carriedSteps).toHaveLength(1)
      expect(carriedSteps[0]?.kind === 'item' && carriedSteps[0].resolution).toMatchObject({
        kind: 'acp-loss-warning',
        identity: {
          recordId: expect.stringContaining(encodeURIComponent(`session-not-restored:${lostKey}`))
        },
        body: { kind: 'status', tone: 'warning', failure: { kind: 'sessionNotRestored' } }
      })
    } finally {
      await reopenHarness.adapter.closeAll()
    }
  })

  it('rejects unreadable or unsupported attachments locally before preparation hooks or option RPCs', async () => {
    const h = createFakeMuseHarness('controls')
    const imgDir = mkdtempSync(join(tmpdir(), 'muse-msp-img-'))
    try {
      await acquireAndOpen(h)
      const hooksCalled: string[] = []
      // Fake server rejects session/setReasoningEffort, so passing effort proves no option RPC ran.
      const missingResult = await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-img-missing',
        executionOptions: { effort: 'high' },
        onInputPreparation: () => hooksCalled.push('prepare'),
        onExecutionSnapshot: () => hooksCalled.push('snapshot'),
        beforeDispatch: async () => {
          hooksCalled.push('beforeDispatch')
        },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'image-ref', path: join(imgDir, 'deleted.png') }]
        }
      })
      expect(missingResult).toMatchObject({
        state: 'rejected',
        rejection: { kind: 'attachmentUnreadable', neverReachedAgent: true }
      })
      expect(hooksCalled).toEqual([])
      expect(h.adapter.heldSends(IDENTITY.sessionId)?.has('cm-img-missing')).toBe(false)

      const unsupportedResult = await h.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-img-unsupported',
        executionOptions: { effort: 'high' },
        body: {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'image-ref', path: join(imgDir, 'notes.txt') }]
        }
      })
      expect(unsupportedResult).toMatchObject({
        state: 'rejected',
        rejection: {
          kind: 'attachmentInvalid',
          attachment: { reason: 'unsupportedType' },
          neverReachedAgent: true
        }
      })

      const aborted = new AbortController()
      aborted.abort(new DOMException('Cancelled', 'AbortError'))
      await expect(
        h.adapter.dispatch({
          sessionId: IDENTITY.sessionId,
          fence: 1,
          clientMessageId: 'cm-img-aborted',
          signal: aborted.signal,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'image-ref', path: join(imgDir, 'deleted.png') }]
          }
        })
      ).rejects.toMatchObject({ name: 'AbortError' })
    } finally {
      rmSync(imgDir, { recursive: true, force: true })
      await h.adapter.closeAll()
    }
  })
})
