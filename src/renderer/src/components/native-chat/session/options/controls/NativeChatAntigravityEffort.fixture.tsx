import { useState } from 'react'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { getAgentSessionOptionCatalog } from '../../../../../../../shared/agent-session/options/agent-session-option-catalog'
import {
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../../../../../../../shared/agent-session/options/structured-agent-session-options'
import {
  structuredAgentSessionCarriedEffort,
  structuredAgentSessionShownSnapshot
} from '../../../../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { antigravityCarriedLevel } from '../../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import type { AgentSessionOptionsResult } from '../../../../../../../shared/agent-session/options/protocol/agent-session-options-result'

type Current = AgentSessionOptionsResult['current']

const levels = (values: string[]) =>
  values.map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) }))

// An agy account's families; the saved settings facts start new chats on Carbon at Medium.
const MODELS: AgentSessionOptionsResult['models'] = [
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    isDefault: true,
    defaultEffort: 'medium',
    efforts: levels(['low', 'medium', 'high'])
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    isDefault: false,
    efforts: levels(['low', 'medium', 'high', 'xhigh'])
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    isDefault: false,
    efforts: levels(['low', 'high'])
  }
]

/** A chat as the host keeps it: its saved picks, the model and level its resume cursor names (once
 *  it ran), and whether it has started. */
type Chat = {
  saved: { model?: string; effort?: string }
  cursor?: { model: string; effort: string }
  newLaunch: boolean
}

const levelsOf = (model: string) =>
  MODELS.find((row) => row.id === model)?.efforts.map((choice) => choice.value) ?? []

/** The host's answer, as its resting read gives it: a saved level where the model offers it, else
 *  the cursor's level as agy carries it to a saved model on resume, shown and not sent. */
function answer({ saved, cursor }: Chat): Current {
  const model = saved.model ?? 'gemini-4-carbon'
  const own = saved.effort && levelsOf(model).includes(saved.effort) ? saved.effort : undefined
  const carried = !cursor
    ? undefined
    : cursor.model === model
      ? cursor.effort
      : saved.model
        ? antigravityCarriedLevel(cursor.effort, levelsOf(model))
        : undefined
  const effort = own ?? carried
  return {
    model,
    ...(effort ? { effort } : {}),
    defaulted: [
      ...(saved.model ? [] : ['model' as const]),
      ...(effort && !own ? ['effort' as const] : [])
    ],
    acceptedInputSources: {
      ...(saved.model ? { model: 'saved' as const } : {}),
      ...(own ? { effort: 'saved' as const } : {})
    }
  }
}

/** The composer's state for the host's answer, through the same shared functions the chat uses. */
function optionState(chat: Chat) {
  const seed = getAgentSessionOptionCatalog('antigravity')!
  return applyStructuredAgentSessionOptions(
    createStructuredAgentSessionOptionState('antigravity', seed),
    seed,
    { models: MODELS, current: answer(chat), sessionNeverStarted: chat.newLaunch },
    { newLaunch: chat.newLaunch }
  )
}

/** A pick saves only its own key; the cursor stays until the chat runs again. An unstarted chat's
 *  model pick also pins the level agy would carry, and drops a held level the model lacks, as the
 *  options write owner does. */
function picked(chat: Chat, id: string, value: string): Chat {
  const saved = { ...chat.saved, [id]: value }
  if (id === 'model' && chat.newLaunch) {
    const carried = structuredAgentSessionCarriedEffort(optionState(chat), value)
    if (carried) {
      saved.effort = carried
    } else if (saved.effort && !levelsOf(value).includes(saved.effort)) {
      delete saved.effort
    }
  }
  return { ...chat, saved }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 250))

function Picker({ start }: { start: Chat }) {
  const [chat, setChat] = useState(start)
  const snapshot = structuredAgentSessionShownSnapshot(optionState(chat))
  const pick = async (id: string, value: unknown) => {
    const next = picked(chat, id, String(value))
    setChat(next)
    return { snapshot: structuredAgentSessionShownSnapshot(optionState(next)) }
  }
  return (
    <div className="flex min-h-[420px] items-end bg-background p-4">
      <NativeChatSessionOptionPickers
        surface={{
          getSnapshot: () => snapshot,
          subscribe: () => () => {},
          setOption: pick,
          invokeAction: async () => ({ snapshot })
        }}
        isWorking={false}
        snapshot={snapshot}
      />
    </div>
  )
}

function picker(start: Chat) {
  return defineFixture({
    width: 420,
    render: () => <Picker start={start} />,
    interact: async () => {
      const trigger = document.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')
      trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      trigger?.click()
      await settle()
    }
  })
}

/** A new chat with no model picked starts on the settings' model and level. */
export const unpickedSettingsDefault = picker({ saved: {}, newLaunch: true })

/** The same chat after picking Neon: the shown level stays as its pick, and runs. */
export const pickedFromSettings = picker(
  picked({ saved: {}, newLaunch: true }, 'model', 'gemini-4-neon')
)

/** A picked model without the settings level: agy rounds Medium down to Flash's Low, so that is pinned. */
export const pickedWithoutSettingsLevel = picker(
  picked({ saved: {}, newLaunch: true }, 'model', 'gemini-3.8-flash')
)

/** An idle chat that picked Neon and ran at Medium resumes there. */
export const restingAfterRun = picker({
  saved: { model: 'gemini-4-neon' },
  cursor: { model: 'gemini-4-neon', effort: 'medium' },
  newLaunch: false
})

/** A chat that ran Neon at Extra high, then picked Flash while idle: it resumes on Flash at High. */
export const restingSwitchedWithoutLevel = picker(
  picked(
    {
      saved: { model: 'gemini-4-neon' },
      cursor: { model: 'gemini-4-neon', effort: 'xhigh' },
      newLaunch: false
    },
    'model',
    'gemini-3.8-flash'
  )
)

/** A model picked before this change, with no level: agy chooses it when it opens. */
export const pickedNotStarted = picker({ saved: { model: 'gemini-4-neon' }, newLaunch: true })
