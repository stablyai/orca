import { afterEach, describe, expect, it } from 'vitest'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { openAntigravityChat as openSharedAntigravityChat } from './acp-antigravity-chat-rig.test-fixture'

const SESSION = 'native-antigravity-session'
const PROMPT = 'session/prompt'
const NEON = 'gemini-4-neon'
const HYDROGEN = 'gemini-4-hydrogen'
const RETIRED = 'gemini-4-retired'

const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

function configFor(currentValue: string, models: readonly string[]) {
  return [
    {
      id: 'mode',
      category: 'mode',
      name: 'Permission mode',
      type: 'select' as const,
      currentValue: 'default',
      options: [{ value: 'default', name: 'Default' }]
    },
    {
      id: 'model',
      category: 'model',
      name: 'Model',
      type: 'select' as const,
      currentValue,
      options: models.map((value) => ({ value, name: value }))
    }
  ]
}

function openAntigravityChat(configure: (agent: AcpScriptedAgent, index: number) => void) {
  return openSharedAntigravityChat(disposals, configure)
}

describe('Antigravity degraded model list recovery', () => {
  it('recycles a degraded resumed child once and delivers the same message with the saved model', async () => {
    const chat = await openAntigravityChat((agent, index) => {
      const degraded = index === 1
      const configOptions = degraded
        ? configFor(HYDROGEN, [HYDROGEN])
        : configFor(NEON, [HYDROGEN, NEON])
      agent.on('session/new', (frame) => agent.reply(frame, { sessionId: SESSION, configOptions }))
      agent.on('session/resume', (frame) => agent.reply(frame, { configOptions }))
      agent.on('session/set_config_option', (frame) => {
        const params = frame.params
        if (
          degraded &&
          typeof params === 'object' &&
          params &&
          'value' in params &&
          params.value === NEON
        ) {
          agent.fail(frame, -32602, 'Invalid params', { details: `Unknown model ID: ${NEON}` })
          return
        }
        agent.reply(frame, { configOptions })
      })
    })

    const initial = chat.send('Start with Neon.', NEON)
    expect(await initial.result).toMatchObject({ ok: true })
    await chat.finishTurn(chat.agents[0]!, initial.id)
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')

    const followUp = chat.send('Continue with Neon.', NEON)
    expect(await followUp.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(followUp.id)).toMatchObject({
        dispatchState: 'accepted',
        options: { model: NEON }
      })
    })

    expect(chat.agents).toHaveLength(3)
    const degradedAgent = chat.agents[1]!
    const freshAgent = chat.agents[2]!
    expect(chat.children[1]!.exited).toBe(true)
    expect(degradedAgent.frames).toContainEqual(
      expect.objectContaining({
        method: 'session/set_config_option',
        params: expect.objectContaining({ configId: 'model', value: NEON })
      })
    )
    expect(degradedAgent.frames.some(({ method }) => method === PROMPT)).toBe(false)
    const resume = await chat.request(freshAgent, 'session/resume')
    expect(resume.params).toMatchObject({ sessionId: SESSION })
    const prompt = await chat.request(freshAgent, PROMPT)
    expect(prompt.params).toMatchObject({
      sessionId: SESSION,
      prompt: [{ type: 'text', text: 'Continue with Neon.' }]
    })
    freshAgent.reply(prompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      const history = await chat.rig.host.history({
        sessionId: HOST_TEST_SESSION,
        direction: 'tail'
      })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                kind: 'turn',
                userItemId: agentJournalSubmissionKey(followUp.id),
                state: 'completed'
              })
            })
          ])
        }
      })
      expect(
        history.ok &&
          history.page.items.some(
            (item) => item.body.kind === 'status' && item.body.tone === 'error'
          )
      ).toBe(false)
    })
  })

  it('bounds recycle to one retry and fails cleanly when a model ID is genuinely unknown', async () => {
    const chat = await openAntigravityChat((agent) => {
      const configOptions = configFor(HYDROGEN, [HYDROGEN])
      agent.on('session/new', (frame) => agent.reply(frame, { sessionId: SESSION, configOptions }))
      agent.on('session/resume', (frame) => agent.reply(frame, { configOptions }))
      agent.on('session/set_config_option', (frame) => {
        const params = frame.params
        if (typeof params === 'object' && params && 'value' in params && params.value === RETIRED) {
          agent.fail(frame, -32602, 'Invalid params', { details: `Unknown model ID: ${RETIRED}` })
          return
        }
        agent.reply(frame, { configOptions })
      })
    })

    const initial = chat.send('Start on Hydrogen.', HYDROGEN)
    expect(await initial.result).toMatchObject({ ok: true })
    await chat.finishTurn(chat.agents[0]!, initial.id)

    const invalid = chat.send('Try retired model.', RETIRED)
    expect(await invalid.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(invalid.id)).toMatchObject({
        dispatchState: 'rejected',
        reason: expect.stringContaining(`Unknown model ID: ${RETIRED}`)
      })
    })

    // Recycled once (initial child + 1 replacement), never looped.
    expect(chat.agents).toHaveLength(2)
    expect(chat.children[0]!.exited).toBe(true)
    expect(chat.children[1]!.exited).toBe(false)
    expect(chat.agents[1]!.frames.some(({ method }) => method === PROMPT)).toBe(false)
  })

  it('recycles once when a degraded child refuses a colon-suffixed gateway variant', async () => {
    const COLON_FAMILY = 'magpie/copilot/claude-opus-4-6'
    const COLON_LOW = `${COLON_FAMILY}:low`
    const COLON_HIGH = `${COLON_FAMILY}:high`
    const chat = await openAntigravityChat((agent, index) => {
      const degraded = index === 1
      let current = degraded ? HYDROGEN : COLON_LOW
      const models = [HYDROGEN, COLON_LOW, COLON_HIGH]
      agent.on('session/new', (frame) =>
        agent.reply(frame, { sessionId: SESSION, configOptions: configFor(current, models) })
      )
      agent.on('session/resume', (frame) =>
        agent.reply(frame, { configOptions: configFor(current, models) })
      )
      agent.on('session/set_config_option', (frame) => {
        const params = frame.params
        const nextValue =
          typeof params === 'object' &&
          params &&
          'value' in params &&
          typeof params.value === 'string'
            ? params.value
            : undefined
        if (degraded && (nextValue === COLON_LOW || nextValue === COLON_HIGH)) {
          agent.fail(frame, -32602, 'Invalid params', { details: `Unknown model ID: ${nextValue}` })
          return
        }
        if (nextValue) {
          current = nextValue
        }
        agent.reply(frame, { configOptions: configFor(current, models) })
      })
    })

    const initial = chat.send('Start on colon variant.', COLON_FAMILY, 'high')
    expect(await initial.result).toMatchObject({ ok: true })
    await chat.finishTurn(chat.agents[0]!, initial.id)
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')

    const followUp = chat.send('Continue on colon variant.', COLON_FAMILY, 'high')
    expect(await followUp.result).toMatchObject({ ok: true })
    await eventually(async () => {
      expect(await chat.rig.submission(followUp.id)).toMatchObject({
        dispatchState: 'accepted',
        options: { model: COLON_FAMILY, effort: 'high' }
      })
    })

    expect(chat.agents).toHaveLength(3)
    expect(chat.children[1]!.exited).toBe(true)
    const freshAgent = chat.agents[2]!
    await chat.finishTurn(freshAgent, followUp.id)
    expect(freshAgent.frames).toContainEqual(
      expect.objectContaining({
        method: 'session/set_config_option',
        params: expect.objectContaining({ configId: 'model', value: COLON_HIGH })
      })
    )
  })
})
