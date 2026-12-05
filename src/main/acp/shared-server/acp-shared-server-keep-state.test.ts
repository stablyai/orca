import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  ACP_KEPT_TEMP_OWNER_FILE,
  acpKeptTempFolderActive,
  acpSharedRelayAttemptId,
  acpSharedRelayChatKeyForAttempt,
  adoptAcpKeptTempFolderForRelay,
  allocateAcpKeptTempFolder
} from '../launch/acp-kept-temp-folders'
import { AcpSharedServerAckFloor } from './acp-shared-server-ack-floor'
import {
  ACP_KEPT_SERVER_STATE_FILE,
  AcpSharedServerKeepStateStore,
  loadAcpSharedServerKeepState
} from './acp-shared-server-keep-state'
import {
  createKeptSharedLeaseSession,
  type AdoptedPromptSlot
} from './acp-shared-server-kept-lease'
import type { RelayedProviderChild } from '../../provider-relay/relayed-provider-child'
import { ACP_PROTOCOL_VERSION, type PromptResponse } from '../generated/acp-protocol.generated'

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-acp-keep-state-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('AcpSharedServerKeepStateStore', () => {
  it('round-trips durable session state, tracks settled prompts until acked, and merges open work', async () => {
    const dir = await makeTempDir()
    const store = new AcpSharedServerKeepStateStore(dir, {
      specKey: 'spec-1',
      accountKey: 'acct-a'
    })
    store.recordAuthenticated('oauth')
    store.recordSessionStart({
      chatId: 'chat-1',
      workload: 'wl-1',
      providerSessionId: 'ps-1',
      startMethod: 'session/new',
      startResponse: { sessionId: 'ps-1', models: { currentModelId: 'm1', availableModels: [] } }
    })
    store.recordSessionUpdate('ps-1', {
      sessionUpdate: 'current_mode_update',
      currentModeId: 'code'
    })
    store.recordSessionUpdate('ps-1', {
      sessionUpdate: 'current_mode_update',
      currentModeId: 'plan'
    })
    store.recordModelChange('chat-1', 'm2')
    store.recordPromptStart('chat-1', {
      requestId: 7,
      clientMessageId: 'msg-1',
      sentAtSeq: 10
    })
    store.recordPromptSettled('chat-1', 7, 15)
    store.recordOpenWork('chat-1', { tasks: ['t1'], subagents: ['s1'] })
    expect(await store.flush()).toBe(true)

    if (process.platform !== 'win32') {
      const info = await stat(join(dir, ACP_KEPT_SERVER_STATE_FILE))
      expect(info.mode & 0o777).toBe(0o600)
    }

    const loaded = await loadAcpSharedServerKeepState(dir)
    expect(loaded).not.toBeNull()
    expect(loaded?.authenticatedMethods).toEqual(['oauth'])
    expect(loaded?.sessions['chat-1']?.modelId).toBe('m2')
    expect(loaded?.sessions['chat-1']?.updates).toEqual([
      {
        sessionId: 'ps-1',
        update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' }
      }
    ])
    expect(loaded?.sessions['chat-1']?.prompts).toEqual([
      { requestId: 7, clientMessageId: 'msg-1', sentAtSeq: 10, settledAtSeq: 15 }
    ])
    expect(store.mergedOpenWork()).toEqual({ tasks: ['t1'], subagents: ['s1'] })

    store.pruneAckedPrompts(14)
    expect(store.session('chat-1')?.prompts).toHaveLength(1)
    store.pruneAckedPrompts(15)
    expect(store.session('chat-1')?.prompts).toHaveLength(0)
  })

  it('reports ensureDurable=false when the state file cannot be written and returns null for corrupt JSON', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, ACP_KEPT_SERVER_STATE_FILE), '{not-json', 'utf8')
    expect(await loadAcpSharedServerKeepState(dir)).toBeNull()

    const missingDir = join(dir, 'gone-subdir')
    const store = new AcpSharedServerKeepStateStore(missingDir, { specKey: 'spec-1' })
    store.recordAuthenticated('oauth')
    expect(await store.ensureDurable(true)).toBe(false)
  })

  it('returns false from ensureDurable when dispose discards dirty state, keeps >8 unacked prompts, and skips identical updates', async () => {
    const dir = await makeTempDir()
    const store = new AcpSharedServerKeepStateStore(dir, { specKey: 'spec-1' })
    store.recordSessionStart({
      chatId: 'chat-1',
      workload: 'wl-1',
      providerSessionId: 'ps-1',
      startMethod: 'session/new',
      startResponse: { sessionId: 'ps-1' }
    })
    for (let i = 1; i <= 260; i += 1) {
      store.recordPromptStart('chat-1', {
        requestId: i,
        clientMessageId: `m-${i}`,
        sentAtSeq: i * 10
      })
      store.recordPromptSettled('chat-1', i, i * 10 + 1)
    }
    expect(store.session('chat-1')?.prompts).toHaveLength(260)
    expect(store.session('chat-1')?.prompts[0]?.requestId).toBe(1)
    expect(await store.flush()).toBe(true)
    const reloaded = await loadAcpSharedServerKeepState(dir)
    expect(reloaded?.sessions['chat-1']?.prompts).toHaveLength(260)
    store.pruneAckedPrompts(2_601)
    expect(store.session('chat-1')?.prompts).toHaveLength(0)

    const beforeMtime = (await stat(join(dir, ACP_KEPT_SERVER_STATE_FILE))).mtimeMs
    store.recordSessionUpdate('ps-1', {
      sessionUpdate: 'current_mode_update',
      currentModeId: 'code'
    })
    expect(await store.flush()).toBe(true)
    const afterFirst = (await stat(join(dir, ACP_KEPT_SERVER_STATE_FILE))).mtimeMs
    expect(afterFirst).toBeGreaterThanOrEqual(beforeMtime)
    store.recordSessionUpdate('ps-1', {
      sessionUpdate: 'current_mode_update',
      currentModeId: 'code'
    })
    // Identical update leaves store clean (ensureDurable(false) does no write).
    expect(await store.ensureDurable(false)).toBe(true)

    store.recordModelChange('chat-1', 'm-unsaved')
    store.dispose()
    expect(await store.ensureDurable(false)).toBe(false)
  })
})

describe('AcpSharedServerAckFloor', () => {
  it('holds the minimum floor across unclaimed frames, open tool calls, and multi-session turns', () => {
    const floor = new AcpSharedServerAckFloor()
    const wake = vi.fn()
    floor.wake(wake)

    floor.notePromptStart('s1', 1)
    floor.notePromptStart('s2', 2)
    floor.observe(
      10,
      JSON.stringify({
        method: 'session/update',
        params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk' } }
      })
    )
    floor.observe(
      12,
      JSON.stringify({
        method: 'session/update',
        params: {
          sessionId: 's2',
          update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1' }
        }
      })
    )
    floor.noteUnclaimedFrame('s3', 8)

    expect(floor.floor()).toBe(8)
    expect(floor.safeAckedSeq()).toBe(7)

    floor.clearUnclaimedSession('s3')
    expect(floor.floor()).toBe(10)
    expect(wake).toHaveBeenCalledTimes(1)

    floor.notePromptEnd('s1', 1)
    expect(floor.floor()).toBe(12)
    expect(wake).toHaveBeenCalledTimes(2)

    floor.noteSessionUpdate({
      sessionId: 's2',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' }
    })
    expect(floor.floor()).toBe(12)

    floor.released(12)
    expect(floor.floor()).toBeNull()
    expect(floor.safeAckedSeq()).toBe(12)
  })

  it('scopes tool calls by session, preserves overflow floors past 256 items, clamps safeAckedSeq, and freezes handoff', () => {
    const floor = new AcpSharedServerAckFloor()
    floor.observe(
      5,
      JSON.stringify({
        method: 'session/update',
        params: { sessionId: 'sA', update: { sessionUpdate: 'tool_call', toolCallId: 'dup' } }
      })
    )
    floor.observe(
      6,
      JSON.stringify({
        method: 'session/update',
        params: { sessionId: 'sB', update: { sessionUpdate: 'tool_call', toolCallId: 'dup' } }
      })
    )
    floor.noteSessionUpdate({
      sessionId: 'sA',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'dup', status: 'completed' }
    })
    // sB's tool call must still hold the floor.
    expect(floor.floor()).toBe(6)
    floor.noteSessionUpdate({
      sessionId: 'sB',
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'dup', status: 'completed' }
    })
    expect(floor.floor()).toBeNull()

    // Overflow beyond 256 unclaimed sessions still holds frame 257 after clearing the first 256.
    const overflow = new AcpSharedServerAckFloor()
    for (let i = 1; i <= 257; i += 1) {
      overflow.observe(i, '{}')
      overflow.noteUnclaimedFrame(`u-${i}`, i)
    }
    for (let i = 1; i <= 256; i += 1) {
      overflow.clearUnclaimedSession(`u-${i}`)
    }
    expect(overflow.floor()).toBe(257)
    expect(overflow.safeAckedSeq()).toBe(256)

    // Clamping and quit handoff freeze.
    const handoff = new AcpSharedServerAckFloor()
    handoff.observe(10, '{}')
    handoff.notePromptStart('s1', 1, 50)
    expect(handoff.safeAckedSeq()).toBe(10)
    handoff.notePromptEnd('s1', 1)
    handoff.freezeForHandoff()
    handoff.observe(15, '{}')
    expect(handoff.safeAckedSeq()).toBe(10)
  })
})

describe('adoptAcpKeptTempFolderForRelay', () => {
  it('adopts a kept folder by relayId or attemptId, rejects wrong daemon instance, and keeps folder on non-proven release', async () => {
    const dataDirectory = await makeTempDir()
    const daemon = { instance: 'daemon-1', pid: 4242, startedAtMs: 1000 }
    const allocated = await allocateAcpKeptTempFolder({
      dataDirectory,
      agent: 'antigravity',
      poolKey: 'pool-a',
      attemptId: 'att-1',
      daemon
    })
    await allocated.updateOwner({
      relayId: 'relay-9',
      agentProcess: { pid: 9999, startedAtMs: 2000 },
      observedAtMs: 2001
    })
    expect(
      acpSharedRelayAttemptId(
        acpSharedRelayChatKeyForAttempt('antigravity', 'att-1'),
        'antigravity'
      )
    ).toBe('att-1')

    await allocated.removeIfProvenExited(false)
    expect(acpKeptTempFolderActive(allocated.path)).toBe(false)
    expect((await stat(join(allocated.path, ACP_KEPT_TEMP_OWNER_FILE))).isFile()).toBe(true)

    const wrongDaemon = await adoptAcpKeptTempFolderForRelay({
      dataDirectory,
      agent: 'antigravity',
      poolKey: 'pool-a',
      relayId: 'relay-9',
      daemonInstance: 'daemon-other'
    })
    expect(wrongDaemon).toBeNull()

    const adopted = await adoptAcpKeptTempFolderForRelay({
      dataDirectory,
      agent: 'antigravity',
      poolKey: 'pool-a',
      relayId: 'relay-9',
      daemonInstance: 'daemon-1'
    })
    expect(adopted?.path).toBe(allocated.path)
    expect(acpKeptTempFolderActive(allocated.path)).toBe(true)

    await adopted?.removeIfProvenExited(true)
    await expect(stat(allocated.path)).rejects.toThrow()
  })
})

describe('createKeptSharedLeaseSession', () => {
  it('answers session start once with saved model and updates, tracks promptReplayedWhole and agentExited', async () => {
    const delivered: { method: string; params: unknown }[] = []
    const settledIds: number[] = []
    const deferred = Promise.withResolvers<PromptResponse>()
    const slot: AdoptedPromptSlot = {
      prompt: { requestId: 11, clientMessageId: 'm-1', sentAtSeq: 20 },
      providerSessionId: 'ps-1',
      delivered: false,
      deferred
    }
    const rawChild = {
      relayId: 'relay-1',
      attachedFrom: 30,
      exited: null,
      attachResult: {
        truncatedThrough: 10,
        exit: { code: 0, signal: null },
        outstanding: [{ id: 11, method: 'session/prompt' }],
        openWork: { task: [['t-other-chat']] },
        endedWork: { task: [['t-ended-saved'], ['t-other-ended']] }
      },
      replayAcked: () => false
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial RelayedProviderChild test double
    const child = rawChild as unknown as RelayedProviderChild

    const kept = createKeptSharedLeaseSession({
      child,
      initialize: { protocolVersion: ACP_PROTOCOL_VERSION },
      saved: {
        chatId: 'chat-1',
        workload: 'wl-1',
        providerSessionId: 'ps-1',
        startMethod: 'session/new',
        startResponse: {
          sessionId: 'ps-1',
          models: { currentModelId: 'old', availableModels: [] }
        },
        updates: [
          {
            sessionId: 'ps-1',
            update: { sessionUpdate: 'current_mode_update', currentModeId: 'plan' }
          }
        ],
        modelId: 'new-model',
        prompts: [slot.prompt],
        openWork: { tasks: ['t-saved', 't-ended-saved'], subagents: [] }
      },
      promptSlots: [slot],
      deliverNotification: (method, params) => delivered.push({ method, params }),
      onPromptSettled: (id) => settledIds.push(id),
      onReleaseOutput: () => {}
    })

    expect((await kept.initialize()).agentCapabilities?.loadSession).toBe(true)
    expect(kept.agentExited).toBe(true)
    // attachedFrom=30 exceeds sentAtSeq=20 even though truncatedThrough=10.
    expect(kept.promptReplayedWhole).toBe(false)
    expect(kept.replayKey).toBe('relay-1:30')
    // Scoped strictly to saved.openWork; sibling daemon work is never leaked.
    expect(kept.openWork('task')).toEqual(['t-saved'])
    expect(kept.openWork('task', true)).toEqual(['t-ended-saved'])

    const started = await kept.answerStart(
      'session/resume',
      { sessionId: 'ps-1' },
      z.object({ models: z.object({ currentModelId: z.string() }) })
    )
    expect(started?.models.currentModelId).toBe('new-model')
    expect(delivered).toHaveLength(1)
    await expect(
      kept.answerStart('session/resume', { sessionId: 'ps-1' }, z.unknown())
    ).rejects.toThrow('agent_kept_running_unrestorable')

    const pending = kept.earlierPrompt()
    deferred.resolve({ stopReason: 'end_turn' })
    expect(await pending).toEqual({ stopReason: 'end_turn' })
    expect(settledIds).toEqual([11])
  })
})
