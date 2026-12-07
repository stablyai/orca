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
  replacementEffortPause,
  noteReplacementPick,
  settleReplacementDispatch
} from './acp-replacement-selection'
import {
  judgeReplacementSelection,
  readBackReplacementSelection
} from './acp-replacement-selection-judge'

const levelModelId = ANTIGRAVITY_LAUNCH_SPEC.dialect.levelModelId

type Listing = { families: string[]; efforts: string[]; model: string; effort: string }

const LABELS: Record<string, string> = {
  'gemini-4-neon': 'Gemini 4 Neon',
  'gemini-3.1-pro': 'Gemini 3.1 Pro',
  low: 'Low',
  medium: 'Medium',
  high: 'High'
}

function config({ families, efforts, model, effort }: Listing): SessionConfigOption[] {
  const select = (id: string, category: string, currentValue: string, values: string[]) => ({
    id,
    name: id,
    category,
    type: 'select' as const,
    currentValue,
    options: values.map((value) => ({ value, name: LABELS[value] ?? value }))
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
  options.replacementReason = 'backend-changed'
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
  /** One send as the adapter runs it: options, then the read-back, then the dispatch the agent took. */
  const send = async (requested: Parameters<typeof applyAcpMessageOptions>[1]) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec, options and the cursor sync
    const acp = session as unknown as AcpStructuredSession
    await applyAcpMessageOptions(acp, requested, setOption, () => true)
    const confirmed = confirmReplacementSelection(session)
    await settleReplacementDispatch(session, confirmed, Promise.resolve({ state: 'accepted' }))
  }
  const pick = (key: string, value: string) => noteReplacementPick(session, key, value)
  return { options, writes, rows, send, pick, session, cursor: () => cursor, connection }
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
      selection: { which: 'model', model: 'gemini-4-neon', effort: 'High' }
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
      body: { kind: 'status', text: 'Now on Gemini 4 Neon after the sign-in changed.' }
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
      label: 'Gemini 4 Neon',
      effortLabel: 'High'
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
    ).toEqual({ kind: 'unavailable', which: 'effort', label: 'Gemini 4 Neon', effortLabel: 'Low' })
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
    ).toMatchObject({ selection: { which: 'effort', model: 'Gemini 4 Neon', effort: 'High' } })
    // Efforts the listing did not report for that model: the read-back catches the effort it kept.
    const unreported = { ...refused, model: 'gemini-3.1-pro' }
    expect(
      await pauseOf(replacedSession(unreported).send({ model: 'gemini-4-neon', effort: 'high' }))
    ).toMatchObject({ selection: { which: 'effort', effort: 'High' } })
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
      options.replacementReason = reason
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

/** A start of `chat` on `cursor`: a replacing one after a sign-in change, or a later reopen. */
async function startOn(
  chat: ReturnType<typeof replacedSession>,
  cursor: string,
  replacing: boolean
): Promise<string | undefined> {
  const input = {
    launch: {
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      resume: { cursor },
      antigravityChatAuth: { method: 'gemini-api-key' }
    },
    connection: chat.connection,
    options: chat.options,
    acquire: { fence: replacing ? 6 : 8 },
    deps: {},
    signal: new AbortController().signal
  }
  const { resumeCursor } = await completeAcpHandshakeLink(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restore reads only these launch fields
    input as unknown as Parameters<typeof completeAcpHandshakeLink>[0],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a resumed start's response is read only for its model inventory, absent here
    (replacing
      ? { kind: 'new', sessionId: 'native-2', response: { sessionId: 'native-2' } }
      : { kind: 'resume', sessionId: 'native-2', response: {} }) as Parameters<
      typeof completeAcpHandshakeLink
    >[1],
    replacing ? { replaces: { key: 'lost', reason: 'backend-changed', replacedAt: 1 } } : null
  )
  return resumeCursor
}

const refuseWrites = (chat: ReturnType<typeof replacedSession>) => {
  chat.connection.setConfigOption = async () => {
    throw new AcpAgentError(-32602, 'Invalid params', { details: 'Model not available' })
  }
}

describe('code review C1', () => {
  it.each([
    ['the new listing lacks it', NO_NEON, false],
    ['the restore write is refused', NEON_ONLY, true]
  ])(
    'C1-1: keeps the model owed across a restart before the first send when %s',
    async (_case, listing, refused) => {
      const first = replacedSession(listing)
      if (refused) {
        refuseWrites(first)
      }
      const cursor = await startOn(
        first,
        '{"v":1,"auth":"agy-login","model":"gemini-4-neon-high"}',
        true
      )
      expect(JSON.parse(cursor!).intendedModel).toEqual({ model: 'gemini-4-neon-high' })
      // Orca restarts before any send: the next start finds the owed model and pauses, never the default.
      const second = replacedSession(listing)
      if (refused) {
        refuseWrites(second)
      }
      second.options.replacementNotice = false
      await startOn(second, cursor!, false)
      expect(await pauseOf(second.send(undefined))).toMatchObject({
        kind: 'selectionUnavailableAfterSignInChange'
      })
    }
  )

  it('C1-2: an effort-only pick runs on the owed model, and recovers from a refused effort', async () => {
    const chat = replacedSession(NEON_ONLY)
    chat.options.replacementIntent = { model: 'gemini-4-neon-high' }
    await chat.send({ effort: 'low' })
    expect(chat.options.read().current).toMatchObject({ model: 'gemini-4-neon', effort: 'low' })

    const refused = replacedSession({
      ...NEON_ONLY,
      model: 'gemini-4-neon',
      effort: 'medium',
      efforts: ['low', 'medium']
    })
    refused.options.replacementIntent = { model: 'gemini-4-neon-high' }
    await pauseOf(refused.send(undefined))
    await refused.send({ effort: 'medium' })
    expect(refused.options.read().current).toMatchObject({
      model: 'gemini-4-neon',
      effort: 'medium'
    })
    expect(JSON.parse(refused.cursor()).intendedModel).toBeUndefined()
  })

  it('C1-3: the agent’s refusal with no reset pauses and keeps the model owed', async () => {
    const chat = replacedSession(NEON_ONLY)
    refuseWrites(chat)
    const paused = await pauseOf(chat.send({ model: 'gemini-4-neon', effort: 'high' }))
    expect(paused).toMatchObject({
      kind: 'selectionUnavailableAfterSignInChange',
      selection: { which: 'model', model: 'Gemini 4 Neon', effort: 'High' }
    })
    expect(paused?.selection?.resetsAt).toBeUndefined()
    expect(JSON.parse(chat.cursor()).intendedModel).toEqual({
      model: 'gemini-4-neon',
      effort: 'high'
    })
  })

  it('C1-5: only a confirmed send the agent took clears the owed model', async () => {
    const chat = replacedSession(NEON_ONLY)
    chat.options.intendedModel = { model: 'gemini-4-neon-high' }
    await settleReplacementDispatch(chat.session, false, Promise.resolve({ state: 'accepted' }))
    await settleReplacementDispatch(chat.session, true, Promise.resolve({ state: 'rejected' }))
    expect(chat.options.intendedModel).toEqual({ model: 'gemini-4-neon-high' })
    await settleReplacementDispatch(chat.session, true, Promise.resolve({ state: 'admitted' }))
    expect(chat.options.intendedModel).toBeNull()
  })

  it('C1-6: a picker change supersedes the owed model before the next start', () => {
    const chat = replacedSession(NEON_ONLY)
    chat.options.intendedModel = { model: 'gemini-4-neon-high' }
    chat.session.syncResumeCursor()
    chat.pick('effort', 'low')
    expect(AGY_CONVERSATION_BACKEND.recordedSelection?.(chat.cursor()).intended).toEqual({
      model: 'gemini-4-neon-high',
      effort: 'low'
    })
    chat.pick('model', 'gemini-3.1-pro')
    expect(AGY_CONVERSATION_BACKEND.recordedSelection?.(chat.cursor()).intended).toBeUndefined()
  })

  it('C1-8: names listed models in pauses, and what runs when nothing was owed', async () => {
    const stuck = replacedSession(NEON_ONLY, true)
    expect(await pauseOf(stuck.send({ model: 'gemini-4-neon', effort: 'high' }))).toMatchObject({
      selection: { which: 'model', model: 'Gemini 4 Neon' }
    })
    const fresh = replacedSession(NEON_ONLY)
    await fresh.send(undefined)
    expect(fresh.rows[0]).toMatchObject({
      body: { text: 'Now on Gemini 3.1 Pro after the sign-in changed.' }
    })
  })
})

describe('code review C2', () => {
  it('C2-1: an effort refusal that names a reset keeps it', async () => {
    const chat = replacedSession({ ...NEON_ONLY, effort: 'medium' })
    const model = chat.connection.setConfigOption
    chat.connection.setConfigOption = async (configId, value) => {
      if (configId === 'thought_level') {
        throw new AcpAgentError(
          -32603,
          '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h30m0s.'
        )
      }
      return model(configId, value)
    }
    expect(await pauseOf(chat.send({ model: 'gemini-4-neon', effort: 'high' }))).toMatchObject({
      selection: {
        which: 'effort',
        model: 'Gemini 4 Neon',
        effort: 'High',
        resetsAt: expect.any(Number)
      }
    })
  })

  it('C2-3: a temporary provider answer keeps its own handling and never reads as unavailable', async () => {
    const chat = replacedSession(NEON_ONLY)
    chat.connection.setConfigOption = async () => {
      throw new AcpAgentError(-32603, 'Internal error', { errorName: 'ServerUnavailable' })
    }
    const error: unknown = await chat.send({ model: 'gemini-4-neon', effort: 'high' }).then(
      () => null,
      (caught: unknown) => caught
    )
    expect(isAgentSessionOptionRejectedError(error) && error.rejection?.kind).not.toBe(
      'selectionUnavailableAfterSignInChange'
    )
  })

  it('C2-3: a refusal pause keeps the agent’s own words for Details', async () => {
    const chat = replacedSession(NEON_ONLY)
    refuseWrites(chat)
    const error: unknown = await chat.send({ model: 'gemini-4-neon' }).then(
      () => null,
      (caught: unknown) => caught
    )
    expect(error).toMatchObject({
      rejection: {
        detail: { audience: 'person', text: expect.stringContaining('Model not available') }
      }
    })
  })

  it('C2-5: once settled, a later effort pick does not revive the old model', async () => {
    const chat = replacedSession(NEON_ONLY)
    chat.options.replacementIntent = { model: 'gemini-4-neon-high' }
    await chat.send(undefined)
    chat.pick('effort', 'low')
    expect(chat.options.intendedModel ?? null).toBeNull()
    expect(chat.options.replacementIntent).toBeUndefined()
  })
})

describe('self-review', () => {
  it('an unconfirmed read-back keeps only a model already owed', () => {
    for (const owed of [false, true]) {
      const chat = replacedSession(NEON_ONLY)
      const read = chat.options.read.bind(chat.options)
      // The agent reports no running model after the write.
      chat.options.read = () => ({ ...read(), current: {} })
      chat.options.replacementSend = {
        intent: { model: 'gemini-4-neon' },
        written: { model: 'gemini-4-neon' },
        label: 'Gemini 4 Neon',
        owed
      }
      expect(confirmReplacementSelection(chat.session)).toBe(false)
      expect(chat.options.intendedModel ?? undefined).toEqual(
        owed ? { model: 'gemini-4-neon' } : undefined
      )
    }
  })
})

describe('code review C4: an effort the new sign-in lacks, with nothing owed (B2)', () => {
  const MEDIUM_ONLY = {
    families: ['gemini-4-neon', 'gemini-3.1-pro'],
    efforts: ['low', 'medium'],
    model: 'gemini-4-neon',
    effort: 'medium'
  }

  it('judges an effort-only send on the running model, and its Retry pauses again until a pick', async () => {
    const chat = replacedSession(MEDIUM_ONLY)
    expect(await pauseOf(chat.send({ effort: 'high' }))).toMatchObject({
      selection: { which: 'effort', model: 'Gemini 4 Neon', effort: 'High' }
    })
    expect(chat.writes).toEqual([])
    // The card keeps no effort: its Retry sends none, and the owed effort still pauses it.
    expect(await pauseOf(chat.send(undefined))).toMatchObject({ selection: { which: 'effort' } })
    chat.pick('effort', 'low')
    await chat.send(undefined)
    expect(chat.writes).toContain('thought_level=low')
  })

  it('keeps an intent when an effort refusal pauses with nothing owed', () => {
    const chat = replacedSession(MEDIUM_ONLY)
    replacementEffortPause(chat.session, 'high')
    expect(chat.options.intendedModel).toEqual({ model: 'gemini-4-neon', effort: 'high' })
  })
})
