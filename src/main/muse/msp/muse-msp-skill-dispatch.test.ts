// Wire-boundary tests for Muse MSP fresh-start skill dispatch, catalog refresh races, and -32032 handling.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotAutomationFacts } from '#shared/bots/automations/bot-automation-rows'
import type { MspRequestOptions } from './msp-connection'
import { MSP_ERROR_CODES, MspConnectionClosedError, MspRpcError } from './msp-protocol'
import {
  acquireAndOpen,
  createFakeMuseHarness,
  IDENTITY,
  stubMspConnection,
  waitUntil
} from './muse-msp-test-harness'

const TEST_AUTOMATION: BotAutomationFacts = {
  id: 'a-1',
  name: 'Daily',
  workspaceId: 'ws-1',
  rrule: 'FREQ=DAILY',
  dtstart: 1,
  enabled: true,
  nextRunAt: 2,
  updatedAt: 1
}

const PNG_HEADER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
])

function startedTurn(
  turnStarts: Record<string, unknown>[],
  params: Record<string, unknown> | undefined,
  onNotification?: (method: string, params: unknown) => void
) {
  turnStarts.push(params ?? {})
  const turnId = `turn-${turnStarts.length}`
  queueMicrotask(() =>
    onNotification?.('turn/completed', {
      sessionId: 'muse-s1',
      turnId,
      terminal: 'completed'
    })
  )
  return {
    commandId: `cmd-${turnStarts.length}`,
    result: {
      commandId: `cmd-${turnStarts.length}`,
      status: 'accepted',
      disposition: 'started',
      turnId
    }
  }
}

describe('Muse MSP fresh-start skill dispatch', () => {
  it('waits for delayed skill/list on fresh skill send, maps qualified selector with arguments and image, omits empty arguments, and does not wait for ordinary text or paths', async () => {
    const imgDir = mkdtempSync(join(tmpdir(), 'muse-skill-img-'))
    const pngPath = join(imgDir, 'shot.png')
    writeFileSync(pngPath, PNG_HEADER)
    const opened = { session: { sessionId: 'muse-s1', approvalMode: 'onRequest' }, viewCursor: '1' }
    let resolveSkills!: (value: unknown) => void
    let skillListCalls = 0
    const turnStarts: Record<string, unknown>[] = []
    const stub = createFakeMuseHarness('core', {}, (_launch, handlers) =>
      stubMspConnection({
        pid: 1,
        request: vi.fn().mockImplementation((method: string) => {
          if (method === 'skill/list') {
            skillListCalls += 1
            return new Promise((resolve) => {
              resolveSkills = resolve
            })
          }
          return Promise.resolve({})
        }),
        command: vi
          .fn()
          .mockImplementation(async (method: string, params?: Record<string, unknown>) => {
            if (method === 'session/start') {
              return { commandId: 'start-1', result: opened }
            }
            if (method === 'turn/start') {
              return startedTurn(turnStarts, params, handlers.onNotification)
            }
            return { commandId: method, result: {} }
          })
      })
    )
    const realStdio = createFakeMuseHarness('core')
    try {
      await acquireAndOpen(stub)
      expect(skillListCalls).toBe(1)

      // Ordinary text, second-slash paths, and reserved built-ins never wait for skill/list.
      for (const [index, text] of [
        'plain hello',
        '/home/x/file.ts',
        '/import/foo bar',
        '/compact now',
        '/mcp'
      ].entries()) {
        const res = await stub.adapter.dispatch({
          sessionId: IDENTITY.sessionId,
          fence: 1,
          clientMessageId: `cm-fast-${index}`,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
        })
        expect(res.state).toBe('accepted')
      }
      expect(turnStarts).toHaveLength(5)
      for (const start of turnStarts) {
        expect(start.displayText).toBeUndefined()
        expect((start.input as { type: string }[])[0]?.type).toBe('text')
      }

      // Fresh skill send awaits the in-flight startup skill/list without issuing a second probe.
      const skillText = '/plugin:review fix this\n/second [Image #1]'
      const pendingSend = stub.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-skill-1',
        body: {
          kind: 'message',
          role: 'user',
          blocks: [
            { type: 'text', text: skillText },
            { type: 'image-ref', path: pngPath }
          ]
        }
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(turnStarts).toHaveLength(5)
      expect(skillListCalls).toBe(1)

      resolveSkills({
        skills: [
          { selector: 'plugin:review', description: 'Plugin review' },
          { selector: 'review', description: 'Review diff' }
        ]
      })
      expect((await pendingSend).state).toBe('accepted')
      expect(skillListCalls).toBe(1)
      expect(turnStarts[5]).toMatchObject({
        displayText: skillText,
        input: [
          {
            type: 'skill',
            selector: 'plugin:review',
            arguments: 'fix this\n/second [Image #1]'
          },
          { type: 'image', mediaType: 'image/png' }
        ]
      })
      expect(
        ((turnStarts[5]?.input as { type: string }[] | undefined) ?? []).some(
          (p) => p.type === 'text'
        )
      ).toBe(false)

      // Bare selector and trailing-whitespace-only selector omit `arguments` while keeping displayText.
      for (const [index, text] of ['/review', '/review   \n  '].entries()) {
        expect(
          (
            await stub.adapter.dispatch({
              sessionId: IDENTITY.sessionId,
              fence: 1,
              clientMessageId: `cm-bare-${index}`,
              body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
            })
          ).state
        ).toBe('accepted')
        const sent = turnStarts.at(-1)!
        expect(sent.displayText).toBe(text)
        expect(sent.input).toEqual([{ type: 'skill', selector: 'review' }])
        expect('arguments' in (sent.input as Record<string, unknown>[])[0]!).toBe(false)
      }

      // Real stdio fake server advertises `selector: 'review'` so readCommands lists it as a skill.
      await acquireAndOpen(realStdio)
      await waitUntil(() =>
        (realStdio.adapter.readCommands(IDENTITY.sessionId) ?? []).some(
          (cmd) => cmd.kind === 'skill' && cmd.name === 'review'
        )
      )
    } finally {
      rmSync(imgDir, { recursive: true, force: true })
      await stub.adapter.closeAll()
      await realStdio.adapter.closeAll()
    }
  })

  it('ignores late stale skill/list after skill/changed, revokes skill authorization on failed or invalid refresh, and respects abort while waiting', async () => {
    const opened = { session: { sessionId: 'muse-s1', approvalMode: 'onRequest' }, viewCursor: '1' }
    let notify!: (method: string, params: unknown) => void
    const deferredSkills: { resolve: (v: unknown) => void; reject: (e: Error) => void }[] = []
    const turnStarts: Record<string, unknown>[] = []
    const stub = createFakeMuseHarness('core', {}, (_launch, handlers) => {
      notify = (method, params) => handlers.onNotification?.(method, params)
      return stubMspConnection({
        pid: 1,
        request: vi.fn().mockImplementation((method: string) => {
          if (method === 'skill/list') {
            return new Promise((resolve, reject) => {
              deferredSkills.push({ resolve, reject })
            })
          }
          return Promise.resolve({})
        }),
        command: vi
          .fn()
          .mockImplementation(async (method: string, params?: Record<string, unknown>) => {
            if (method === 'session/start') {
              return { commandId: 'start-1', result: opened }
            }
            if (method === 'turn/start') {
              return startedTurn(turnStarts, params, handlers.onNotification)
            }
            return { commandId: method, result: {} }
          })
      })
    })
    try {
      await acquireAndOpen(stub)
      expect(deferredSkills).toHaveLength(1)

      // skill/changed during startup starts a fresh request (not coalesced into request 1).
      notify('skill/changed', { sessionId: 'muse-s1' })
      expect(deferredSkills).toHaveLength(2)

      // Request 1 resolves late with old-skill; must be ignored while request 2 is still latest.
      const pendingNew = stub.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-new',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/new-skill go' }] }
      })
      deferredSkills[0]!.resolve({ skills: [{ selector: 'old-skill' }] })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(turnStarts).toHaveLength(0)

      deferredSkills[1]!.resolve({ skills: [{ selector: 'new-skill' }] })
      expect((await pendingNew).state).toBe('accepted')
      expect(turnStarts[0]).toMatchObject({
        displayText: '/new-skill go',
        input: [{ type: 'skill', selector: 'new-skill', arguments: 'go' }]
      })

      // old-skill from the superseded read stays plain text.
      expect(
        (
          await stub.adapter.dispatch({
            sessionId: IDENTITY.sessionId,
            fence: 1,
            clientMessageId: 'cm-old',
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/old-skill' }] }
          })
        ).state
      ).toBe('accepted')
      expect(turnStarts[1]?.input).toEqual([{ type: 'text', text: '/old-skill' }])

      // Failed latest refresh revokes earlier authorization and triggers no extra skill/list on send.
      notify('skill/changed', { sessionId: 'muse-s1' })
      expect(deferredSkills).toHaveLength(3)
      deferredSkills[2]!.reject(new Error('skill/list boom'))
      await new Promise((resolve) => setTimeout(resolve, 20))

      expect(
        (
          await stub.adapter.dispatch({
            sessionId: IDENTITY.sessionId,
            fence: 1,
            clientMessageId: 'cm-after-fail',
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/new-skill' }] }
          })
        ).state
      ).toBe('accepted')
      expect(deferredSkills).toHaveLength(3)
      expect(turnStarts[2]?.input).toEqual([{ type: 'text', text: '/new-skill' }])
      expect(turnStarts[2]?.displayText).toBeUndefined()

      // Invalid payload also authorizes no skill.
      notify('skill/changed', { sessionId: 'muse-s1' })
      deferredSkills[3]!.resolve({ skills: 'not-an-array' })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(
        (
          await stub.adapter.dispatch({
            sessionId: IDENTITY.sessionId,
            fence: 1,
            clientMessageId: 'cm-invalid',
            body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/new-skill' }] }
          })
        ).state
      ).toBe('accepted')
      expect(turnStarts[3]?.input).toEqual([{ type: 'text', text: '/new-skill' }])

      // Abort while waiting for an in-flight skill/list throws the abort reason with zero writes.
      notify('skill/changed', { sessionId: 'muse-s1' })
      expect(deferredSkills).toHaveLength(5)
      const ac = new AbortController()
      const abortedSend = stub.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-abort',
        signal: ac.signal,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/new-skill' }] }
      })
      const abortReason = new Error('user stopped')
      ac.abort(abortReason)
      await expect(abortedSend).rejects.toBe(abortReason)
      expect(turnStarts).toHaveLength(4)
    } finally {
      await stub.adapter.closeAll()
    }
  })

  it('re-evaluates skill dispatch on changed preparedBody, honors message/origin/quoted/interleaved guards, and permits CLI and automation-run instructions', async () => {
    const imgDir = mkdtempSync(join(tmpdir(), 'muse-skill-guard-'))
    const pngPath = join(imgDir, 'a.png')
    writeFileSync(pngPath, PNG_HEADER)
    const opened = { session: { sessionId: 'muse-s1', approvalMode: 'onRequest' }, viewCursor: '1' }
    const turnStarts: Record<string, unknown>[] = []
    const stub = createFakeMuseHarness('core', {}, (_launch, handlers) =>
      stubMspConnection({
        pid: 1,
        request: vi.fn().mockImplementation(async (method: string) => {
          if (method === 'skill/list') {
            return { skills: [{ selector: 'review' }, { selector: 'deploy' }] }
          }
          return {}
        }),
        command: vi
          .fn()
          .mockImplementation(async (method: string, params?: Record<string, unknown>) => {
            if (method === 'session/start') {
              return { commandId: 'start-1', result: opened }
            }
            if (method === 'turn/start') {
              return startedTurn(turnStarts, params, handlers.onNotification)
            }
            return { commandId: method, result: {} }
          })
      })
    )
    try {
      await acquireAndOpen(stub)
      await waitUntil(() => (stub.adapter.readCommands(IDENTITY.sessionId)?.length ?? 0) > 2)

      // Changed preparedBody at admission re-evaluates to the new skill.
      let seenAttempt = 0
      expect(
        (
          await stub.adapter.dispatch({
            sessionId: IDENTITY.sessionId,
            fence: 1,
            clientMessageId: 'cm-rebuilt-skill',
            body: {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: '/review old' }]
            },
            admitFreshInput: async (enqueue) => {
              seenAttempt += 1
              const body: AgentJournalMessageItem = {
                kind: 'message',
                role: 'user',
                blocks: [{ type: 'text', text: '/deploy now' }]
              }
              return enqueue('ask', false, seenAttempt === 1 ? body : undefined)
            }
          })
        ).state
      ).toBe('accepted')
      expect(turnStarts.at(-1)).toMatchObject({
        displayText: '/deploy now',
        input: [{ type: 'skill', selector: 'deploy', arguments: 'now' }]
      })

      // Changed preparedBody that prepends context ahead of the original body stays plain text.
      let prependAttempt = 0
      const origBody: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: '/review fix' }]
      }
      expect(
        (
          await stub.adapter.dispatch({
            sessionId: IDENTITY.sessionId,
            fence: 1,
            clientMessageId: 'cm-rebuilt-ctx',
            body: origBody,
            admitFreshInput: async (enqueue) => {
              prependAttempt += 1
              const withCtx: AgentJournalMessageItem = {
                ...origBody,
                blocks: [{ type: 'text', text: '/deploy context' }, ...origBody.blocks]
              }
              return enqueue('ask', false, prependAttempt === 1 ? withCtx : undefined)
            }
          })
        ).state
      ).toBe('accepted')
      expect(turnStarts.at(-1)?.displayText).toBeUndefined()
      expect(turnStarts.at(-1)?.input).toEqual([
        { type: 'text', text: '/deploy context' },
        { type: 'text', text: '/review fix' }
      ])

      // Negative guard cases: all stay plain text with no displayText.
      const plainCases: {
        body: AgentJournalMessageItem
        prependedContext?: { blocks: number } | { textChars: number }
      }[] = [
        { body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/missing' }] } },
        { body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/Review' }] } },
        { body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/review,' }] } },
        { body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: ' /review' }] } },
        {
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'run /review' }] }
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            command: { name: 'review' },
            blocks: [{ type: 'text', text: '/review' }]
          }
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            sentAs: 'goal',
            blocks: [{ type: 'text', text: '/review' }]
          }
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            from: { kind: 'agent', senders: [], orchestration: null },
            blocks: [{ type: 'text', text: '/review' }]
          }
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            origin: 'connector',
            blocks: [{ type: 'text', text: '/review' }]
          }
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            origin: 'bot-created',
            blocks: [{ type: 'text', text: '/review' }]
          }
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            memorySource: 'Late report in #room',
            blocks: [{ type: 'text', text: '/review' }]
          }
        },
        {
          prependedContext: { blocks: 1 },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/review' }] }
        },
        {
          prependedContext: { textChars: 5 },
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/review' }] }
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            quoted: [[0, 7]],
            blocks: [{ type: 'text', text: '/review' }]
          }
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            quoted: [[3, 7]],
            blocks: [{ type: 'text', text: '/review' }]
          }
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            origin: 'automation-run',
            automationRun: {
              runId: 'r-1',
              automation: TEST_AUTOMATION,
              trigger: 'scheduled',
              instructionsLength: 4
            },
            blocks: [{ type: 'text', text: '/review' }]
          }
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            blocks: [
              { type: 'text', text: '/review first' },
              { type: 'image-ref', path: pngPath },
              { type: 'text', text: 'second' }
            ]
          }
        }
      ]
      for (const [index, entry] of plainCases.entries()) {
        expect(
          (
            await stub.adapter.dispatch({
              sessionId: IDENTITY.sessionId,
              fence: 1,
              clientMessageId: `cm-plain-${index}`,
              body: entry.body,
              ...(entry.prependedContext ? { prependedContext: entry.prependedContext } : {})
            })
          ).state
        ).toBe('accepted')
        const sent = turnStarts.at(-1)!
        expect(sent.displayText).toBeUndefined()
        expect((sent.input as { type: string }[]).some((part) => part.type === 'skill')).toBe(false)
      }

      // Positive cases: CLI typedBy.by=agent, automation-run within instructionsLength, consecutive text blocks.
      const skillCases: { body: AgentJournalMessageItem; displayText: string; args: string }[] = [
        {
          body: {
            kind: 'message',
            role: 'user',
            typedBy: { by: 'agent' },
            blocks: [{ type: 'text', text: '/review via cli' }]
          },
          displayText: '/review via cli',
          args: 'via cli'
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            origin: 'automation-run',
            memorySource: 'Automation Daily',
            automationRun: {
              runId: 'r-2',
              automation: TEST_AUTOMATION,
              trigger: 'event',
              instructionsLength: 7
            },
            quoted: [[7, 29]],
            blocks: [{ type: 'text', text: '/review\n\n[Orca event: PR #1]' }]
          },
          displayText: '/review\n\n[Orca event: PR #1]',
          args: '[Orca event: PR #1]'
        },
        {
          body: {
            kind: 'message',
            role: 'user',
            blocks: [
              { type: 'text', text: '/review' },
              { type: 'text', text: 'second line' }
            ]
          },
          displayText: '/review\nsecond line',
          args: 'second line'
        }
      ]
      for (const [index, entry] of skillCases.entries()) {
        expect(
          (
            await stub.adapter.dispatch({
              sessionId: IDENTITY.sessionId,
              fence: 1,
              clientMessageId: `cm-pos-${index}`,
              body: entry.body
            })
          ).state
        ).toBe('accepted')
        expect(turnStarts.at(-1)).toMatchObject({
          displayText: entry.displayText,
          input: [{ type: 'skill', selector: 'review', arguments: entry.args }]
        })
      }
    } finally {
      rmSync(imgDir, { recursive: true, force: true })
      await stub.adapter.closeAll()
    }
  })

  it('evicts selector and refreshes on -32032 without retrying or leaking session id, preserves unknown on post-write disconnect, and keeps turn/steer plain with -32030 fallback', async () => {
    const opened = { session: { sessionId: 'muse-s1', approvalMode: 'onRequest' }, viewCursor: '1' }
    let notify!: (method: string, params: unknown) => void
    let skillListCalls = 0
    let failSkillNotFound = true
    let disconnectAfterWrite = false
    let rejectNextSteer = false
    const turnStarts: Record<string, unknown>[] = []
    const turnSteers: Record<string, unknown>[] = []
    const stub = createFakeMuseHarness('core', {}, (_launch, handlers) => {
      notify = (method, params) => handlers.onNotification?.(method, params)
      return stubMspConnection({
        pid: 1,
        request: vi.fn().mockImplementation(async (method: string) => {
          if (method === 'skill/list') {
            skillListCalls += 1
            return skillListCalls === 1
              ? { skills: [{ selector: 'review' }, { selector: 'deploy' }] }
              : { skills: [{ selector: 'deploy' }] }
          }
          return {}
        }),
        command: vi
          .fn()
          .mockImplementation(
            async (
              method: string,
              params?: Record<string, unknown>,
              options?: MspRequestOptions
            ) => {
              if (method === 'session/start') {
                return { commandId: 'start-1', result: opened }
              }
              if (method === 'turn/steer') {
                turnSteers.push(params ?? {})
                options?.onWrite?.()
                if (rejectNextSteer) {
                  rejectNextSteer = false
                  throw new MspRpcError(MSP_ERROR_CODES.commandRejected, 'Turn already finished')
                }
                return {
                  commandId: `steer-${turnSteers.length}`,
                  result: {
                    commandId: `steer-${turnSteers.length}`,
                    status: 'accepted',
                    turnId: params?.expectedTurnId
                  }
                }
              }
              if (method === 'turn/start') {
                turnStarts.push(params ?? {})
                options?.onWrite?.()
                if (failSkillNotFound) {
                  failSkillNotFound = false
                  throw new MspRpcError(
                    MSP_ERROR_CODES.skillNotFound,
                    'Skill review not found in session muse-s1'
                  )
                }
                if (disconnectAfterWrite) {
                  disconnectAfterWrite = false
                  throw new MspConnectionClosedError()
                }
                const turnId = `turn-${turnStarts.length}`
                queueMicrotask(() =>
                  handlers.onNotification?.('turn/completed', {
                    sessionId: 'muse-s1',
                    turnId,
                    terminal: 'completed'
                  })
                )
                return {
                  commandId: `cmd-${turnStarts.length}`,
                  result: {
                    commandId: `cmd-${turnStarts.length}`,
                    status: 'accepted',
                    disposition: 'started',
                    turnId
                  }
                }
              }
              return { commandId: method, result: {} }
            }
          )
      })
    })
    try {
      await acquireAndOpen(stub)
      await waitUntil(() => (stub.adapter.readCommands(IDENTITY.sessionId)?.length ?? 0) === 4)

      // Stale skill rejected with -32032: no retry, neverReachedAgent, no session ID leak, immediate eviction + 1 refresh.
      const rejected = await stub.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-stale',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/review fix' }] }
      })
      expect(rejected.state).toBe('rejected')
      if (rejected.state === 'rejected') {
        expect(rejected.reason).toBe("Muse didn't accept this message.")
        expect(rejected.reason).not.toContain('muse-s1')
        expect(rejected.rejection).toEqual({
          kind: 'providerRejected',
          neverReachedAgent: true
        })
      }
      expect(turnStarts).toHaveLength(1)
      expect(turnStarts[0]?.input).toEqual([
        { type: 'skill', selector: 'review', arguments: 'fix' }
      ])
      expect(
        (stub.adapter.readCommands(IDENTITY.sessionId) ?? []).some((c) => c.name === 'review')
      ).toBe(false)
      expect(skillListCalls).toBe(2)

      // Explicit manual resend now sends literal text and succeeds without looping.
      const resent = await stub.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-resend',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/review fix' }] }
      })
      expect(resent.state).toBe('accepted')
      expect(turnStarts).toHaveLength(2)
      expect(turnStarts[1]?.input).toEqual([{ type: 'text', text: '/review fix' }])
      expect(turnStarts[1]?.displayText).toBeUndefined()

      // Active turn: explicit steer sends plain text (never skill).
      notify('turn/started', { sessionId: 'muse-s1', turnId: 'turn-live' })
      await waitUntil(() => stub.adapter.liveTurnId(IDENTITY.sessionId) === 'p:muse-s1:turn-live')
      const steered = await stub.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-steer',
        liveTurnId: 'p:muse-s1:turn-live',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/deploy now' }] }
      })
      expect(steered.state).toBe('accepted')
      expect(turnSteers[0]?.input).toEqual([{ type: 'text', text: '/deploy now' }])

      // Opportunistic steer rejected with -32030 falls back to fresh turn/start with skill part.
      rejectNextSteer = true
      const fallbackStart = await stub.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-steer-fallback',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/deploy now' }] }
      })
      expect(fallbackStart.state).toBe('accepted')
      expect(turnSteers[1]?.input).toEqual([{ type: 'text', text: '/deploy now' }])
      expect(turnStarts.at(-1)).toMatchObject({
        displayText: '/deploy now',
        input: [{ type: 'skill', selector: 'deploy', arguments: 'now' }]
      })

      // End live turn, then verify post-write disconnect returns unknown with zero duplicate writes.
      notify('turn/completed', {
        sessionId: 'muse-s1',
        turnId: 'turn-live',
        terminal: 'completed'
      })
      await waitUntil(() => stub.adapter.liveTurnId(IDENTITY.sessionId) === null)
      const beforeDisconnectStarts = turnStarts.length
      disconnectAfterWrite = true
      const unknown = await stub.adapter.dispatch({
        sessionId: IDENTITY.sessionId,
        fence: 1,
        clientMessageId: 'cm-disconnect',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/deploy prod' }] }
      })
      expect(unknown.state).toBe('unknown')
      expect(turnStarts).toHaveLength(beforeDisconnectStarts + 1)
    } finally {
      await stub.adapter.closeAll()
    }
  })
})
