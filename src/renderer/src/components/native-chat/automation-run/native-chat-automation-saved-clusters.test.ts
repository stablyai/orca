import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { buildNativeChatTranscriptSlots } from '../conversation/slots/native-chat-transcript-slots'
import { nativeChatReceiptCaptionFor } from './native-chat-automation-saved-clusters'

type Saved = NonNullable<NativeChatMessage['automationSaved']>

let clock = 0
const row = (
  id: string,
  role: NativeChatMessage['role'],
  text: string,
  extra: Partial<NativeChatMessage> = {}
): NativeChatMessage => ({
  id,
  role,
  source: 'transcript',
  timestamp: (clock += 1),
  blocks: text ? [{ type: 'text', text }] : [],
  ...extra
})

const saved = (id: string, extra: Partial<Saved['automation']> = {}): NativeChatMessage =>
  row(id, 'system', '', {
    automationSaved: {
      change: 'created',
      resultsTo: 'chat',
      automation: {
        id,
        name: `Automation ${id}`,
        enabled: true,
        nextRunAt: 0,
        updatedAt: 0,
        dtstart: 0,
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        workspaceId: null,
        bot: { botId: 'bot-1' },
        ...extra
      }
    }
  })

/** Each drawn row's members, a bot chat's update fold marked `fold:`. */
function drawn(
  messages: NativeChatMessage[],
  botChat = false,
  timedRows?: { key: string; at: number }[]
): string[] {
  return buildNativeChatTranscriptSlots({
    messages,
    turnKeys: messages.map(() => 'turn-1'),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false,
    botChat,
    timedRows
  }).flatMap((slot) => {
    if (slot.kind !== 'message') {
      return []
    }
    const ids = (slot.itemNotes ?? slot.updates ?? [slot.message]).map((member) => member.id)
    return [`${slot.updates ? 'fold:' : ''}${ids.join('+')}`]
  })
}

describe('nativeChatSavedAutomationClusters', () => {
  it('joins automations saved one after another into one receipt', () => {
    expect(
      drawn([
        row('reply', 'assistant', 'Saved four automations.'),
        saved('a'),
        saved('b', { enabled: false }),
        saved('c'),
        saved('d')
      ])
    ).toEqual(['reply', 'a+b+c+d'])
  })

  it('ends the receipt at a wait, which draws its own row', () => {
    expect(drawn([saved('a'), saved('wait', { once: { by: 1 } }), saved('b')])).toEqual([
      'a',
      'wait',
      'b'
    ])
  })

  it("draws the receipt in a bot's chat instead of folding it with background updates", () => {
    expect(drawn([row('reply', 'assistant', 'Saved two.'), saved('a'), saved('b')], true)).toEqual([
      'reply',
      'a+b'
    ])
  })

  it('ends the receipt where a timed row draws between two saves', () => {
    const a = saved('a')
    const approval = { key: 'approval', at: (a.timestamp ?? 0) + 0.5 }
    expect(drawn([a, saved('b'), saved('c')], true, [approval])).toEqual(['a', 'b+c'])
  })

  it('counts a long run of saves in one caption on its first receipt', () => {
    const messages = Array.from({ length: 10 }, (_, index) => saved(`s${index}`))
    const slots = buildNativeChatTranscriptSlots({
      messages,
      turnKeys: messages.map(() => 'turn-1'),
      liveTurnKey: undefined,
      receipts: new Map(),
      turnStatuses: { active: null, completedByTurn: {} },
      turnDiffs: new Map(),
      expandedTurnKeys: new Set(),
      isWorking: false,
      lifecycleWorking: false
    })
    // One caption, "Created 10 automations", over both windowed slots; the second draws none.
    expect(
      slots.map((slot) =>
        slot.kind === 'message' ? (nativeChatReceiptCaptionFor(slot)?.length ?? null) : 'other'
      )
    ).toEqual([10, null])
  })
})
