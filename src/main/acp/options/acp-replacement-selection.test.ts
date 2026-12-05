import { describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { AGY_CONVERSATION_BACKEND } from '../../antigravity/agy-conversation-backend'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { isAgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { AcpStructuredOptions } from './acp-structured-options'
import { AcpAgentError } from '../transport/acp-errors'
import { completeAcpHandshakeLink } from './acp-resume-cursor-sync'
import { writeAcpSessionOption } from './acp-session-option-write'
import {
  confirmReplacementSelection,
  judgeReplacementSelection,
  readBackReplacementSelection,
  settleReplacementSelection
} from './acp-replacement-selection'

const levelModelId = ANTIGRAVITY_LAUNCH_SPEC.dialect.levelModelId

type Listing = { families: string[]; efforts: string[]; model: string; effort: string }

function config({ families, efforts, model, effort }: Listing): SessionConfigOption[] {
  const select = (id: string, category: string, currentValue: string, values: string[]) => ({
    id,
    name: id,
    category,
    type: 'select' as const,
    currentValue,
    options: values.map((value) => ({ value, name: value }))
  })
  return [
    select('model', 'model', model, families),
    select('thought_level', 'thought_level', effort, efforts)
  ]
}

/** An Antigravity session on a replaced backend, whose writes land as the agent reports them back,
 *  unless `stuck` keeps the agent on its own model. */
function replacedSession(listing: Listing, stuck = false) {
  const options = new AcpStructuredOptions(ANTIGRAVITY_LAUNCH_SPEC.dialect)
  options.adoptSession({ configOptions: config(listing) }, 'new')
  options.replacedBackend = true
  options.replacementNotice = true
  const writes: string[] = []
  const rows: ProviderTimelineEvent[] = []
  let cursor = '{"v":1,"auth":"gemini-api-key","model":"gemini-3.1-pro-high"}'
  const connection = {
    setConfigOption: async (configId: string, value: string) => {
      writes.push(`${configId}=${value}`)
      return {
        configOptions: options.configOptions.map((option) =>
          option.id === configId && option.type === 'select' && !stuck
            ? { ...option, currentValue: value }
            : option
        )
      }
    },
    setModel: async () => ({})
  }
  const session = {
    spec: ANTIGRAVITY_LAUNCH_SPEC,
    options,
    lane: {
      apply: (events: ProviderTimelineEvent[]) => rows.push(...events),
      translator: { providerSessionId: 'native-2' }
    },
    syncResumeCursor: () => {
      const next = AGY_CONVERSATION_BACKEND.withIntendedModel?.(
        cursor,
        options.intendedModel ?? null
      )
      cursor = next ?? cursor
    }
  }
  const setOption = async (key: string, value: string) => {
    options.notePick(key)
    await writeAcpSessionOption(connection, options, options.write(key, value)!, {
      agent: 'antigravity',
      timeoutMs: 1000,
      key,
      value
    })
  }
  /** One send as the adapter runs it: options, then the read-back, then the dispatch. */
  const send = async (requested: Parameters<typeof applyAcpMessageOptions>[1]) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec, options and the cursor sync
    const acp = session as unknown as AcpStructuredSession
    await applyAcpMessageOptions(acp, requested, setOption, () => true)
    confirmReplacementSelection(session)
    settleReplacementSelection(session)
  }
  return { options, writes, rows, send, cursor: () => cursor, connection }
}

const NEON_ONLY = {
  families: ['gemini-4-neon', 'gemini-3.1-pro'],
  efforts: ['low', 'medium', 'high'],
  model: 'gemini-3.1-pro',
  effort: 'high'
}
const NO_NEON = { ...NEON_ONLY, families: ['gemini-3.1-pro'] }

const pauseOf = async (sending: Promise<unknown>) => {
  const error: unknown = await sending.then(
    () => null,
    (caught: unknown) => caught
  )
  expect(isAgentSessionOptionRejectedError(error)).toBe(true)
  return isAgentSessionOptionRejectedError(error) ? error.rejection : undefined
}

describe('the bug: a replaced backend never silently runs its default model', () => {
  it('pauses a pinned chat whose model the new sign-in does not list (it ran the default before)', async () => {
    const { send, writes, cursor } = replacedSession(NO_NEON)
    const rejection = await pauseOf(send({ model: 'gemini-4-neon', effort: 'high' }))
    expect(rejection).toMatchObject({
      kind: 'selectionUnavailableAfterSignInChange',
      selection: { which: 'model', model: 'gemini-4-neon', effort: 'high' }
    })
    expect(writes).toEqual([])
    expect(JSON.parse(cursor()).intendedModel).toEqual({ model: 'gemini-4-neon', effort: 'high' })
  })

  it('pauses an unpinned chat whose recorded model the new sign-in does not list', async () => {
    const { send, options } = replacedSession(NO_NEON)
    options.replacementIntent = { model: 'gemini-4-neon-high' }
    expect(await pauseOf(send(undefined))).toMatchObject({
      selection: { which: 'model', model: 'gemini-4-neon-high' }
    })
  })

  it('keeps an unpinned chat on its recorded model when the new sign-in lists it', async () => {
    const { send, options, writes, rows } = replacedSession(NEON_ONLY)
    options.replacementIntent = { model: 'gemini-4-neon-high' }
    await send(undefined)
    expect(writes).toEqual(['model=gemini-4-neon'])
    expect(options.read().current).toMatchObject({ model: 'gemini-4-neon', effort: 'high' })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      item: 'selection-transition:native-2',
      body: { kind: 'status', text: 'Now on gemini-4-neon after the sign-in changed.' }
    })
  })
})

describe('rows, judged on the live listing', () => {
  const listed = [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: [{ value: 'high', label: 'High' }] },
    { id: 'gemini-3.5-flash-low', label: 'Gemini 3.5 Flash (Low)', efforts: [] },
    {
      id: 'magpie/copilot/gemini-4-neon',
      label: 'Magpie Neon',
      efforts: [{ value: 'high', label: 'High' }]
    }
  ]
  it('M1: a listed family, by hyphen and colon concrete ids, and an id the listing names itself', () => {
    expect(
      judgeReplacementSelection({ model: 'gemini-4-neon-high' }, listed, levelModelId)
    ).toEqual({
      kind: 'apply',
      model: 'gemini-4-neon',
      effort: 'high',
      label: 'Gemini 4 Neon'
    })
    expect(
      judgeReplacementSelection(
        { model: 'magpie/copilot/gemini-4-neon:high' },
        listed,
        levelModelId
      )
    ).toMatchObject({ kind: 'apply', model: 'magpie/copilot/gemini-4-neon', effort: 'high' })
    // CR-3: listed as its own row, it is that model, never its family's missing level.
    expect(
      judgeReplacementSelection({ model: 'gemini-3.5-flash-low' }, listed, levelModelId)
    ).toMatchObject({ kind: 'apply', model: 'gemini-3.5-flash-low' })
  })
  it('M2: a listing without the family', () => {
    expect(
      judgeReplacementSelection({ model: 'gemini-4-argon-high' }, listed, levelModelId)
    ).toMatchObject({ kind: 'unavailable', which: 'model' })
  })
  it('M3: no listing is no proof', () => {
    expect(judgeReplacementSelection({ model: 'gemini-4-neon-high' }, [], levelModelId)).toEqual({
      kind: 'unknown'
    })
  })
  it('E1, E2 and E3: an offered effort, a refused one, and an effort list nobody reported', () => {
    expect(
      judgeReplacementSelection({ model: 'gemini-4-neon', effort: 'high' }, listed, levelModelId)
    ).toMatchObject({ kind: 'apply', effort: 'high' })
    expect(
      judgeReplacementSelection({ model: 'gemini-4-neon', effort: 'low' }, listed, levelModelId)
    ).toEqual({ kind: 'unavailable', which: 'effort', label: 'Gemini 4 Neon', effort: 'low' })
    expect(
      judgeReplacementSelection(
        { model: 'gemini-3.5-flash-low', effort: 'high' },
        listed,
        levelModelId
      )
    ).toMatchObject({ kind: 'apply', effort: 'high' })
  })
  it('V1, V2a and V2b: a matching read-back, none, and another model or effort', () => {
    const wrote = { model: 'gemini-4-neon', effort: 'high' }
    expect(
      readBackReplacementSelection(wrote, { model: 'gemini-4-neon', effort: 'high' }, levelModelId)
    ).toEqual({ kind: 'confirmed' })
    expect(readBackReplacementSelection(wrote, {}, levelModelId)).toEqual({ kind: 'unconfirmed' })
    expect(
      readBackReplacementSelection(wrote, { model: 'gemini-3.1-pro', effort: 'high' }, levelModelId)
    ).toEqual({ kind: 'mismatch', which: 'model' })
    expect(
      readBackReplacementSelection(wrote, { model: 'gemini-4-neon', effort: 'low' }, levelModelId)
    ).toEqual({ kind: 'mismatch', which: 'effort' })
  })
})

describe('sends on a replaced backend', () => {
  it('E2: pauses on an effort the new sign-in refuses, naming the effort', async () => {
    const refused = {
      ...NEON_ONLY,
      model: 'gemini-4-neon',
      effort: 'medium',
      efforts: ['low', 'medium']
    }
    expect(
      await pauseOf(replacedSession(refused).send({ model: 'gemini-4-neon', effort: 'high' }))
    ).toMatchObject({ selection: { which: 'effort', model: 'gemini-4-neon', effort: 'high' } })
    // Efforts the listing did not report for that model: the read-back catches the effort it kept.
    const unreported = { ...refused, model: 'gemini-3.1-pro' }
    expect(
      await pauseOf(replacedSession(unreported).send({ model: 'gemini-4-neon', effort: 'high' }))
    ).toMatchObject({ selection: { which: 'effort', effort: 'high' } })
  })

  it('V2b: pauses when the agent keeps running another model after the write', async () => {
    const { send, cursor } = replacedSession(NEON_ONLY, true)
    expect(await pauseOf(send({ model: 'gemini-4-neon', effort: 'high' }))).toMatchObject({
      selection: { which: 'model' }
    })
    expect(JSON.parse(cursor()).intendedModel).toEqual({ model: 'gemini-4-neon', effort: 'high' })
  })

  it('keeps the intent across a pause, judges again on retry, and clears it only on a confirmed send', async () => {
    const listing = { ...NEON_ONLY, families: ['gemini-3.1-pro'] }
    const { send, options, cursor } = replacedSession(listing)
    options.replacementIntent = { model: 'gemini-4-neon-high' }
    await pauseOf(send(undefined))
    expect(JSON.parse(cursor()).intendedModel).toEqual({ model: 'gemini-4-neon-high' })
    // The sign-in lists Neon again: the retry is judged on the live listing, not the pause.
    options.adoptConfigOptions(
      config({ ...listing, families: ['gemini-4-neon', 'gemini-3.1-pro'] })
    )
    await send(undefined)
    expect(options.read().current).toMatchObject({ model: 'gemini-4-neon', effort: 'high' })
    expect(JSON.parse(cursor()).intendedModel).toBeUndefined()
  })

  it('a deliberate new pick supersedes the kept intent', async () => {
    const { send, options, cursor } = replacedSession(NEON_ONLY)
    options.intendedModel = { model: 'gemini-4-carbon-high' }
    await send({ model: 'gemini-3.1-pro', effort: 'high' })
    expect(options.read().current.model).toBe('gemini-3.1-pro')
    expect(JSON.parse(cursor()).intendedModel).toBeUndefined()
  })

  it('leaves a backend that was never replaced as it was', async () => {
    const { send, options, writes } = replacedSession(NO_NEON)
    options.replacedBackend = false
    await send({ model: 'gemini-3.1-pro', effort: 'high' })
    expect(writes).toEqual([])
    expect(options.replacementSend).toBeUndefined()
  })
})

describe('a reset time only from the agent’s own refusal', () => {
  it('names when it resets only when the refused write said so', async () => {
    const quota = replacedSession(NEON_ONLY)
    quota.connection.setConfigOption = async () => {
      throw new AcpAgentError(
        -32603,
        '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h30m0s.'
      )
    }
    const limited = await pauseOf(quota.send({ model: 'gemini-4-neon', effort: 'high' }))
    expect(limited?.selection?.resetsAt).toEqual(expect.any(Number))
    // A listing without the model proves its absence, never when it comes back.
    const absent = await pauseOf(replacedSession(NO_NEON).send({ model: 'gemini-4-neon' }))
    expect(absent?.selection?.resetsAt).toBeUndefined()
  })
})

describe('the restore when the backend is replaced', () => {
  it.each(['backend-changed', 'poisoned'])(
    'writes the recorded model back before the first send when the new sign-in lists it (%s)',
    async (reason) => {
      const { options, connection, writes } = replacedSession(NEON_ONLY)
      options.replacedBackend = true
      const input = {
        launch: {
          spec: ANTIGRAVITY_LAUNCH_SPEC,
          resume: { cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high"}' },
          antigravityChatAuth: { method: 'gemini-api-key' }
        },
        connection,
        options,
        acquire: { fence: 6 },
        deps: {},
        signal: new AbortController().signal
      }
      const { resumeCursor } = await completeAcpHandshakeLink(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore reads only these launch fields
        input as unknown as Parameters<typeof completeAcpHandshakeLink>[0],
        { kind: 'new', sessionId: 'native-2', response: { sessionId: 'native-2' } },
        { replaces: { key: 'lost', reason, replacedAt: 1 } }
      )
      expect(writes).toEqual(['model=gemini-4-neon'])
      expect(options.read().current).toMatchObject({ model: 'gemini-4-neon', effort: 'high' })
      expect(JSON.parse(resumeCursor!)).toMatchObject({ auth: 'gemini-api-key' })
    }
  )
})
