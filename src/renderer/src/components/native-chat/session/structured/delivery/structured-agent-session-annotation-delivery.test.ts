import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  mocks,
  SESSION,
  target,
  deferredCalls,
  okSubmission,
  flush,
  send,
  sendCalls
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender.test-fixture'
import type { StructuredAgentSessionAttachmentPreparationControls } from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-slot'
import {
  resetStructuredAgentSessionSendsForTests,
  reserveStructuredAgentSessionSend,
  sendStructuredAgentSessionMessage,
  stopStructuredAgentSessionSends
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import {
  discardStructuredLaunchPrompts,
  issueStructuredLaunchPromptForCreate,
  prepareStructuredLaunchPromptForCreate,
  stageStructuredLaunchPrompt
} from '@/lib/agent-session/launch/structured-agent-session-staged-prompt'
import { getStructuredAgentSessionPendingSends } from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-attempt'

describe('structured agent session annotation delivery handoff', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.call.mockReset()
    mocks.handBack.mockClear()
    mocks.compatible.mockReset()
    mocks.compatible.mockResolvedValue(undefined)
    mocks.hostSupports.mockReset()
    mocks.hostSupports.mockResolvedValue(true)
    noteStructuredAgentSessionFence(SESSION, 4)
  })

  afterEach(() => {
    discardStructuredLaunchPrompts(SESSION)
    resetStructuredAgentSessionSendsForTests()
    vi.useRealTimers()
  })

  it('preserves annotation scope when handing back a send cancelled during attachment preparation', async () => {
    const prepareAttachments = <T extends { text: string }>(
      _input: T,
      _isCurrent: () => boolean,
      _controls?: StructuredAgentSessionAttachmentPreparationControls
    ) => new Promise<T>(() => {})

    const uploading = send('Draft\n\n> Quoted.\n\nComment.', { prepareAttachments })
    await flush()
    expect(sendCalls()).toBe(0)

    stopStructuredAgentSessionSends(SESSION)
    expect(await uploading.outcome).toBe('returned')
    expect(mocks.handBack).toHaveBeenCalledTimes(1)
    expect(mocks.handBack.mock.calls[0]?.[6]).toBe(JSON.stringify(['structured', target, SESSION]))
  })

  it('returns an unissued non-upload chained send on pagehide without touching an issued predecessor', async () => {
    const listeners = new Map<string, Set<() => void>>()
    vi.stubGlobal('window', {
      addEventListener: (event: string, listener: () => void) => {
        const set = listeners.get(event) ?? new Set()
        set.add(listener)
        listeners.set(event, set)
      },
      removeEventListener: (event: string, listener: () => void) => {
        listeners.get(event)?.delete(listener)
      }
    })
    try {
      const calls = deferredCalls()
      const first = send('first issued')
      await flush()
      expect(calls).toHaveLength(1)
      const second = send('second chained')
      await flush()
      expect(calls).toHaveLength(1)

      for (const listener of listeners.get('pagehide') ?? []) {
        listener()
      }
      expect(await second.outcome).toBe('returned')
      expect(mocks.handBack).toHaveBeenCalledTimes(1)
      expect(mocks.handBack.mock.calls[0]?.[1]).toBe(second.clientMessageId)
      expect(mocks.handBack.mock.calls[0]?.[6]).toBe(
        JSON.stringify(['structured', target, SESSION])
      )
      expect(getStructuredAgentSessionPendingSends(SESSION).map((e) => e.clientMessageId)).toEqual([
        first.clientMessageId
      ])

      calls[0]!.resolve(okSubmission(first.clientMessageId, 'accepted'))
      expect(await first.outcome).toBe('recorded')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('aborts direct and chained send admission when onCreated refuses reservation', async () => {
    const calls = deferredCalls()
    const directRefused = sendStructuredAgentSessionMessage({
      sessionId: SESSION,
      target,
      text: 'blocked direct',
      onCreated: () => false
    })
    expect(directRefused).toBeNull()
    expect(calls).toHaveLength(0)
    expect(getStructuredAgentSessionPendingSends(SESSION)).toEqual([])

    const first = send('in flight')
    await flush()
    expect(calls).toHaveLength(1)

    const chainedRefused = sendStructuredAgentSessionMessage({
      sessionId: SESSION,
      target,
      text: 'blocked chained',
      onCreated: () => false
    })
    expect(chainedRefused).toBeNull()
    expect(getStructuredAgentSessionPendingSends(SESSION).map((e) => e.clientMessageId)).toEqual([
      first.clientMessageId
    ])

    calls[0]!.resolve(okSubmission(first.clientMessageId, 'accepted'))
    expect(await first.outcome).toBe('recorded')
  })

  it('fails closed before RPC dispatch when onIssued returns false', async () => {
    const calls = deferredCalls()
    const onIssued = vi.fn(() => false)
    const sent = send('blocked at issue', { onIssued })
    await flush()
    expect(onIssued).toHaveBeenCalledOnce()
    expect(calls).toHaveLength(0)
    expect(await sent.outcome).toBe('returned')
    expect(mocks.handBack).toHaveBeenCalledTimes(1)
  })

  it('passes the effective outgoing body to onIssued when skills are stripped on send', async () => {
    const calls = deferredCalls()
    const skills = [{ name: 'pdf', path: '/skills/pdf/SKILL.md' }]
    mocks.hostSupports.mockResolvedValueOnce(false)
    const strippedBodies: { skills?: unknown }[] = []
    const stripped = send('$pdf with skill stripped', {
      skills,
      onIssued: (body) => {
        strippedBodies.push(body)
        return true
      }
    })
    await flush()
    expect(calls).toHaveLength(1)
    expect(strippedBodies).toHaveLength(1)
    expect(strippedBodies[0]?.skills).toBeUndefined()
    calls[0]!.resolve(okSubmission(stripped.clientMessageId, 'accepted'))
    expect(await stripped.outcome).toBe('recorded')

    mocks.hostSupports.mockResolvedValueOnce(true)
    const keptBodies: { skills?: unknown }[] = []
    const kept = send('$pdf with skill kept', {
      skills,
      onIssued: (body) => {
        keptBodies.push(body)
        return true
      }
    })
    await flush()
    expect(keptBodies[0]?.skills).toEqual(skills)
    calls[1]!.resolve(okSubmission(kept.clientMessageId, 'accepted'))
    expect(await kept.outcome).toBe('recorded')
  })

  it('passes the effective outgoing body to onIssued and honors false return on create issuance', async () => {
    const skills = [{ name: 'pdf', path: '/skills/pdf/SKILL.md' }]
    const seen: unknown[] = []
    const reserved = reserveStructuredAgentSessionSend({
      sessionId: SESSION,
      text: '$pdf first message',
      skills,
      onIssued: (body) => {
        seen.push(body)
        return true
      }
    })
    expect(reserved).not.toBeNull()
    const prompt = stageStructuredLaunchPrompt(SESSION, '$pdf first message', { skills })
    prompt.slot?.release()
    prompt.slot = reserved
    const { firstMessage } = prepareStructuredLaunchPromptForCreate(SESSION, target, false)
    expect(firstMessage?.body.skills).toBeUndefined()
    expect(issueStructuredLaunchPromptForCreate(SESSION)).toBe(true)
    expect(seen).toEqual([firstMessage?.body])

    // When takesSkills is true, original body with skills is forwarded.
    discardStructuredLaunchPrompts(SESSION)
    const keptSeen: unknown[] = []
    const keptReserved = reserveStructuredAgentSessionSend({
      sessionId: SESSION,
      text: '$pdf first message kept',
      skills,
      onIssued: (body) => {
        keptSeen.push(body)
        return true
      }
    })
    const keptPrompt = stageStructuredLaunchPrompt(SESSION, '$pdf first message kept', { skills })
    keptPrompt.slot?.release()
    keptPrompt.slot = keptReserved
    const keptPrepared = prepareStructuredLaunchPromptForCreate(SESSION, target, true)
    expect(keptPrepared.firstMessage?.body.skills).toEqual(skills)
    expect(issueStructuredLaunchPromptForCreate(SESSION)).toBe(true)
    expect(keptSeen).toEqual([keptPrepared.firstMessage?.body])

    discardStructuredLaunchPrompts(SESSION)
    const blockedReserved = reserveStructuredAgentSessionSend({
      sessionId: SESSION,
      text: 'blocked create',
      onIssued: () => false
    })
    const blockedPrompt = stageStructuredLaunchPrompt(SESSION, 'blocked create')
    blockedPrompt.slot?.release()
    blockedPrompt.slot = blockedReserved
    prepareStructuredLaunchPromptForCreate(SESSION, target, true)
    expect(issueStructuredLaunchPromptForCreate(SESSION)).toBe(false)
  })
})
