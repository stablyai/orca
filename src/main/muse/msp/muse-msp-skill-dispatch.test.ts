// Wire-boundary tests for Muse MSP fresh-start skill dispatch, first-list waits, refreshes, and -32032 handling.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotAutomationFacts } from '#shared/bots/automations/bot-automation-rows'
import { commitInputDecision } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { AgentSessionPrependedContext } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { MspRequestOptions } from './msp-connection'
import { MSP_ERROR_CODES, MspConnectionClosedError, MspRpcError } from './msp-protocol'
import {
  acquireAndOpen,
  createFakeMuseHarness,
  IDENTITY,
  stubMspConnection
} from './muse-msp-test-harness'

const AUTO: BotAutomationFacts = {
  id: 'a-1',
  name: 'Daily',
  workspaceId: 'ws-1',
  rrule: 'FREQ=DAILY',
  dtstart: 1,
  enabled: true,
  nextRunAt: 2,
  updatedAt: 1
}
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d])
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const txt = (text: string) => ({ type: 'text' as const, text })
const msg = (text: string, extra?: Partial<AgentJournalMessageItem>): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [txt(text)],
  ...extra
})
const skillsOf = (...selectors: string[]) => ({
  skills: selectors.map((selector) => ({ selector }))
})
const skillPart = (selector: string, args?: string) => ({
  type: 'skill',
  selector,
  ...(args ? { arguments: args } : {})
})
const inputParts = (sent: Record<string, unknown>): Record<string, unknown>[] =>
  Array.isArray(sent.input)
    ? sent.input.filter(
        (part): part is Record<string, unknown> => typeof part === 'object' && part !== null
      )
    : []

function createSkillHarness() {
  const opened = { session: { sessionId: 'muse-s1', approvalMode: 'onRequest' }, viewCursor: '1' }
  const skillReads: PromiseWithResolvers<unknown>[] = []
  const turnStarts: Record<string, unknown>[] = []
  const turnSteers: Record<string, unknown>[] = []
  let notify!: (method: string, params: unknown) => void
  let nextStartError: Error | null = null
  let rejectNextSteer = false
  let heldLeave: PromiseWithResolvers<unknown> | null = null
  let seq = 0

  const harness = createFakeMuseHarness('core', {}, (_launch, handlers) => {
    notify = (method, params) => handlers.onNotification?.(method, params)
    return stubMspConnection({
      pid: 1,
      request: vi.fn().mockImplementation((method: string) => {
        if (method !== 'skill/list') {
          return Promise.resolve({})
        }
        const read = Promise.withResolvers<unknown>()
        skillReads.push(read)
        return read.promise
      }),
      command: vi
        .fn()
        .mockImplementation(
          async (method: string, params?: Record<string, unknown>, opts?: MspRequestOptions) => {
            if (method === 'session/start') {
              return { commandId: 'start-1', result: opened }
            }
            if (method === 'session/leave' && heldLeave) {
              return await heldLeave.promise
            }
            if (method === 'turn/steer') {
              turnSteers.push(params ?? {})
              opts?.onWrite?.()
              if (rejectNextSteer) {
                rejectNextSteer = false
                throw new MspRpcError(MSP_ERROR_CODES.commandRejected, 'Turn already finished')
              }
              const commandId = `steer-${turnSteers.length}`
              return {
                commandId,
                result: { commandId, status: 'accepted', turnId: params?.expectedTurnId }
              }
            }
            if (method === 'turn/start') {
              turnStarts.push(params ?? {})
              opts?.onWrite?.()
              if (nextStartError) {
                const err = nextStartError
                nextStartError = null
                throw err
              }
              const turnId = `turn-${turnStarts.length}`
              const commandId = `cmd-${turnStarts.length}`
              queueMicrotask(() =>
                notify('turn/completed', { sessionId: 'muse-s1', turnId, terminal: 'completed' })
              )
              return {
                commandId,
                result: { commandId, status: 'accepted', disposition: 'started', turnId }
              }
            }
            return { commandId: method, result: {} }
          }
        )
    })
  })

  const send = (
    body: string | AgentJournalMessageItem,
    extra?: Partial<Parameters<typeof harness.adapter.dispatch>[0]>
  ) =>
    harness.adapter.dispatch({
      sessionId: IDENTITY.sessionId,
      fence: 1,
      clientMessageId: `cm-${++seq}`,
      body: typeof body === 'string' ? msg(body) : body,
      ...extra
    })

  return {
    adapter: harness.adapter,
    skillReads,
    turnStarts,
    turnSteers,
    open: () => acquireAndOpen(harness),
    close: () => harness.adapter.closeAll(),
    notify: (method: string, params: unknown) => notify(method, params),
    failStart: (err: Error) => {
      nextStartError = err
    },
    rejectSteer: () => {
      rejectNextSteer = true
    },
    holdLeave: () => {
      heldLeave = Promise.withResolvers<unknown>()
      return () => heldLeave?.resolve({ commandId: 'leave', result: { left: true } })
    },
    send,
    sendOk: async (
      body: string | AgentJournalMessageItem,
      extra?: Partial<Parameters<typeof harness.adapter.dispatch>[0]>
    ) => {
      expect((await send(body, extra)).state).toBe('accepted')
      return turnStarts.at(-1)!
    }
  }
}

describe('Muse MSP fresh-start skill dispatch', () => {
  it('waits once for delayed first list, maps skill with arguments and image, omits empty args, excludes builtins, and reads selector from real fake server', async () => {
    const imgDir = mkdtempSync(join(tmpdir(), 'muse-skill-img-'))
    const pngPath = join(imgDir, 'shot.png')
    writeFileSync(pngPath, PNG)
    const h = createSkillHarness()
    const realStdio = createFakeMuseHarness('core')
    try {
      await h.open()
      for (const text of ['plain hello', '/home/x/file.ts', '/import/foo bar', '/']) {
        expect((await h.sendOk(text)).input).toEqual([txt(text)])
      }
      const skillText = '/plugin:review fix this\n/second [Image #1]'
      const pending = h.send(
        msg('', { blocks: [txt(skillText), { type: 'image-ref', path: pngPath }] })
      )
      await flush()
      expect(h.turnStarts).toHaveLength(4)

      // Newer startup read resolving first unblocks waiter immediately; late #1 cannot win.
      h.notify('skill/changed', { sessionId: 'muse-s1' })
      h.skillReads[1]!.resolve(skillsOf('plugin:review', 'review', 'compact', 'mcp'))
      expect((await pending).state).toBe('accepted')
      expect(h.turnStarts[4]).toMatchObject({
        displayText: skillText,
        input: [
          skillPart('plugin:review', 'fix this\n/second [Image #1]'),
          { type: 'image', mediaType: 'image/png' }
        ]
      })
      h.skillReads[0]!.resolve(skillsOf('stale-only'))
      await flush()
      for (const text of ['/stale-only', '/compact now', '/mcp']) {
        expect((await h.sendOk(text)).input).toEqual([txt(text)])
      }
      for (const text of ['/review', '/review   \n  ']) {
        const sent = await h.sendOk(text)
        expect(sent).toMatchObject({ displayText: text, input: [skillPart('review')] })
        expect('arguments' in inputParts(sent)[0]!).toBe(false)
      }

      await acquireAndOpen(realStdio)
      await realStdio.adapter.refreshCommands(IDENTITY.sessionId)
      expect(
        (realStdio.adapter.readCommands(IDENTITY.sessionId) ?? []).some(
          (c) => c.kind === 'skill' && c.name === 'review'
        )
      ).toBe(true)
    } finally {
      rmSync(imgDir, { recursive: true, force: true })
      await h.close()
      await realStdio.adapter.closeAll()
    }
  })

  it('aborts, fails, or closes cleanly while waiting, sends at once with old list during refresh, keeps last list on failure, and ignores late older answers', async () => {
    const h = createSkillHarness()
    const failedFirst = createSkillHarness()
    const closing = createSkillHarness()
    try {
      await h.open()
      const ac = new AbortController()
      const reason = new Error('user stopped')
      const aborted = h.send('/review', { signal: ac.signal })
      await flush()
      ac.abort(reason)
      await expect(aborted).rejects.toBe(reason)
      expect(h.turnStarts).toHaveLength(0)

      // First-list wait ends when read #1 settles even if read #2 is still open; later refreshes never prolong or re-wait.
      await failedFirst.open()
      const waitingOnFail = failedFirst.send('/review')
      await flush()
      failedFirst.notify('skill/changed', { sessionId: 'muse-s1' })
      failedFirst.skillReads[0]!.reject(new Error('first list failed'))
      await flush()
      expect(failedFirst.turnStarts).toHaveLength(1)
      expect((await waitingOnFail).state).toBe('accepted')
      expect(failedFirst.turnStarts[0]?.input).toEqual([txt('/review')])

      let retryAttempt = 0
      const noRewait = failedFirst.send('/review', {
        admitFreshInput: async (eq) => {
          if (++retryAttempt === 1) {
            failedFirst.notify('skill/changed', { sessionId: 'muse-s1' })
            return commitInputDecision(eq('ask', false, msg('/review changed')))
          }
          return commitInputDecision(eq('ask', false))
        }
      })
      await flush()
      expect(failedFirst.turnStarts).toHaveLength(2)
      expect((await noRewait).state).toBe('accepted')
      expect(failedFirst.turnStarts[1]?.input).toEqual([txt('/review changed')])

      await closing.open()
      const releaseLeave = closing.holdLeave()
      const closedWait = closing.send('/review')
      await flush()
      const closeDone = closing.close()
      expect(await closedWait).toMatchObject({
        state: 'rejected',
        rejection: { kind: 'notDelivered', neverReachedAgent: true }
      })
      expect(closing.turnStarts).toHaveLength(0)
      closing.skillReads[0]!.resolve(skillsOf('review'))
      await flush()
      releaseLeave()
      await closeDone

      h.skillReads[0]!.resolve(skillsOf('review'))
      await flush()

      // Refresh in flight: send goes out immediately with old list; failed refresh keeps it.
      h.notify('skill/changed', { sessionId: 'muse-s1' })
      expect((await h.sendOk('/review now')).input).toEqual([skillPart('review', 'now')])
      h.skillReads[1]!.reject(new Error('skill/list boom'))
      await flush()
      expect((await h.sendOk('/review still')).input).toEqual([skillPart('review', 'still')])

      // Overlapping refreshes: newer (#4) settles first, late older (#3) cannot win.
      h.notify('skill/changed', { sessionId: 'muse-s1' })
      h.notify('skill/changed', { sessionId: 'muse-s1' })
      h.skillReads[3]!.resolve(skillsOf('deploy'))
      await flush()
      h.skillReads[2]!.resolve(skillsOf('older-skill'))
      await flush()
      expect((await h.sendOk('/older-skill')).input).toEqual([txt('/older-skill')])
      expect((await h.sendOk('/deploy prod')).input).toEqual([skillPart('deploy', 'prod')])
    } finally {
      await h.close()
      await failedFirst.close()
      await closing.close()
    }
  })

  it('keeps guarded messages as today, allows CLI/automation/multi-text skills, and re-evaluates rebuilt bodies', async () => {
    const imgDir = mkdtempSync(join(tmpdir(), 'muse-skill-guard-'))
    const pngPath = join(imgDir, 'a.png')
    writeFileSync(pngPath, PNG)
    const h = createSkillHarness()
    try {
      await h.open()
      h.skillReads[0]!.resolve(skillsOf('review', 'deploy'))
      await flush()

      const autoRun = (instructionsLength: number, trigger: 'scheduled' | 'event') => ({
        origin: 'automation-run' as const,
        automationRun: { runId: 'r-1', automation: AUTO, trigger, instructionsLength }
      })
      const img = { type: 'image-ref' as const, path: pngPath }
      const plain: [AgentJournalMessageItem, AgentSessionPrependedContext?][] = [
        ...['/missing', '/Review', '/review,', ' /review', 'run /review'].map(
          (t): [AgentJournalMessageItem] => [msg(t)]
        ),
        [msg('/review', { command: { name: 'review' } })],
        [msg('/review', { sentAs: 'goal' })],
        [msg('/review', { from: { kind: 'agent', senders: [], orchestration: null } })],
        [msg('/review', { origin: 'connector' })],
        [msg('/review', { origin: 'bot-created' })],
        [msg('/review', { memorySource: 'Late report in #room' })],
        [msg('/review'), { blocks: 1 }],
        [msg('/review'), { textChars: 5 }],
        [msg('/review', { quoted: [[0, 7]] })],
        [msg('/review', { quoted: [[3, 7]] })],
        [msg('/review', autoRun(4, 'scheduled'))],
        [msg('', { blocks: [img, txt('/review')] })],
        [msg('', { blocks: [txt('/review first'), img, txt('second')] })]
      ]
      for (const [body, prependedContext] of plain) {
        const sent = await h.sendOk(body, prependedContext ? { prependedContext } : undefined)
        expect(sent.displayText).toBeUndefined()
        expect(inputParts(sent).some((p) => p.type === 'skill')).toBe(false)
      }
      const skills: [AgentJournalMessageItem, string, string][] = [
        [msg('/review via cli', { typedBy: { by: 'agent' } }), '/review via cli', 'via cli'],
        [
          msg('/review\n\n[Orca event: PR #1]', {
            ...autoRun(7, 'event'),
            memorySource: 'Automation Daily',
            quoted: [[7, 29]]
          }),
          '/review\n\n[Orca event: PR #1]',
          '[Orca event: PR #1]'
        ],
        [msg('', { blocks: [txt('/review'), txt('line 2')] }), '/review\nline 2', 'line 2']
      ]
      for (const [body, displayText, args] of skills) {
        expect(await h.sendOk(body)).toMatchObject({
          displayText,
          input: [skillPart('review', args)]
        })
      }
      // Rebuild: added/re-split context stays plain; removed context (blocks or textChars) enables skill.
      const orig = msg('/review fix')
      const withCtx = { ...orig, blocks: [txt('/deploy context'), ...orig.blocks] }
      const rebuild = (
        initial: AgentJournalMessageItem,
        next: AgentJournalMessageItem,
        prependedContext?: AgentSessionPrependedContext
      ) => {
        let attempt = 0
        return h.sendOk(initial, {
          ...(prependedContext ? { prependedContext } : {}),
          admitFreshInput: async (eq) =>
            commitInputDecision(eq('ask', false, ++attempt === 1 ? next : undefined))
        })
      }
      const rebuildPlain: [
        AgentJournalMessageItem,
        AgentJournalMessageItem,
        AgentSessionPrependedContext | undefined,
        unknown[]
      ][] = [
        [orig, withCtx, undefined, [txt('/deploy context'), txt('/review fix')]],
        [
          msg('/review ctx own'),
          msg('', { blocks: [txt('/review ctx'), txt('own')] }),
          { textChars: 12 },
          [txt('/review ctx'), txt('own')]
        ]
      ]
      for (const [initial, next, ctx, expected] of rebuildPlain) {
        const sent = await rebuild(initial, next, ctx)
        expect(sent.displayText).toBeUndefined()
        expect(sent.input).toEqual(expected)
      }
      const rebuildSkill: [AgentJournalMessageItem, AgentSessionPrependedContext][] = [
        [withCtx, { blocks: 1 }],
        [msg('ctx: /review fix'), { textChars: 5 }]
      ]
      for (const [initial, ctx] of rebuildSkill) {
        expect(await rebuild(initial, orig, ctx)).toMatchObject({
          displayText: '/review fix',
          input: [skillPart('review', 'fix')]
        })
      }
    } finally {
      rmSync(imgDir, { recursive: true, force: true })
      await h.close()
    }
  })

  it('evicts refused skill on -32032 without re-asking Muse, keeps steering plain with -32030 fallback, and sends nothing twice on post-write disconnect', async () => {
    const h = createSkillHarness()
    try {
      await h.open()
      h.skillReads[0]!.resolve(skillsOf('review', 'deploy'))
      await flush()

      // Pre-refusal refresh already in flight cannot restore a skill evicted by -32032.
      void h.adapter.refreshCommands(IDENTITY.sessionId).catch(() => undefined)
      expect(h.skillReads).toHaveLength(2)
      h.failStart(
        new MspRpcError(MSP_ERROR_CODES.skillNotFound, 'Skill review not found in session muse-s1')
      )
      expect(await h.send('/review fix')).toMatchObject({
        state: 'rejected',
        reason: "Muse didn't accept this message.",
        rejection: { kind: 'providerRejected', neverReachedAgent: true }
      })
      expect(h.turnStarts).toHaveLength(1)
      expect(h.skillReads).toHaveLength(2)
      h.skillReads[1]!.resolve(skillsOf('review', 'deploy'))
      await flush()
      expect(
        (h.adapter.readCommands(IDENTITY.sessionId) ?? []).some((c) => c.name === 'review')
      ).toBe(false)

      // Resend goes out as plain text; a later refresh asked after eviction can restore it.
      const resent = await h.sendOk('/review fix')
      expect(resent.input).toEqual([txt('/review fix')])
      expect(resent.displayText).toBeUndefined()
      h.notify('skill/changed', { sessionId: 'muse-s1' })
      h.skillReads[2]!.resolve(skillsOf('review', 'deploy'))
      await flush()
      expect((await h.sendOk('/review back')).input).toEqual([skillPart('review', 'back')])

      h.notify('turn/started', { sessionId: 'muse-s1', turnId: 'turn-live' })
      await flush()
      expect((await h.send('/deploy now', { liveTurnId: 'p:muse-s1:turn-live' })).state).toBe(
        'accepted'
      )
      expect(h.turnSteers[0]?.input).toEqual([txt('/deploy now')])

      h.rejectSteer()
      expect(await h.sendOk('/deploy now')).toMatchObject({
        displayText: '/deploy now',
        input: [skillPart('deploy', 'now')]
      })
      expect(h.turnSteers[1]?.input).toEqual([txt('/deploy now')])

      h.notify('turn/completed', {
        sessionId: 'muse-s1',
        turnId: 'turn-live',
        terminal: 'completed'
      })
      await flush()
      const before = h.turnStarts.length
      h.failStart(new MspConnectionClosedError())
      expect((await h.send('/deploy prod')).state).toBe('unknown')
      expect(h.turnStarts).toHaveLength(before + 1)
    } finally {
      await h.close()
    }
  })
})
