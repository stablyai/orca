import { useState } from 'react'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { getAgentSessionOptionCatalog } from '../../../../../../../shared/agent-session/options/agent-session-option-catalog'
import {
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../../../../../../../shared/agent-session/options/structured-agent-session-options'
import { structuredAgentSessionShownSnapshot } from '../../../../../../../shared/agent-session/options/view/structured-agent-session-option-view'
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

/** The composer's state for a host answer, through the same shared functions the chat uses. */
function optionState(current: Current, newLaunch: boolean) {
  const seed = getAgentSessionOptionCatalog('antigravity')!
  return applyStructuredAgentSessionOptions(
    createStructuredAgentSessionOptionState('antigravity', seed),
    seed,
    { models: MODELS, current, sessionNeverStarted: newLaunch },
    { newLaunch }
  )
}

/** A pick as the host answers it: a model-only pick saves no level, and the resume cursor's level
 *  is shown only while the chat stays on the model it ran. */
function picked(current: Current, id: string, value: string): Current {
  const model = id === 'model' ? value : current.model
  const cursorLevel = id !== 'effort' && current.defaulted?.includes('effort') === true
  const kept =
    id === 'effort' ? value : cursorLevel && model !== current.model ? undefined : current.effort
  // The host answers a level only under a model that lists it.
  const effort = MODELS.find((row) => row.id === model)?.efforts.some((e) => e.value === kept)
    ? kept
    : undefined
  const { effort: _dropped, ...rest } = current
  const saved = effort !== undefined && !cursorLevel
  return {
    ...rest,
    [id]: value,
    ...(effort ? { effort } : {}),
    defaulted: effort !== undefined && cursorLevel ? ['effort'] : [],
    acceptedInputSources: { model: 'saved', ...(saved ? { effort: 'saved' } : {}) }
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 250))

function Picker({ start, newLaunch }: { start: Current; newLaunch: boolean }) {
  const [current, setCurrent] = useState(start)
  const snapshot = structuredAgentSessionShownSnapshot(optionState(current, newLaunch))
  const pick = async (id: string, value: unknown) => {
    const next = picked(current, id, String(value))
    setCurrent(next)
    return { snapshot: structuredAgentSessionShownSnapshot(optionState(next, newLaunch)) }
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

function picker(start: Current, newLaunch: boolean) {
  return defineFixture({
    width: 420,
    render: () => <Picker start={start} newLaunch={newLaunch} />,
    interact: async () => {
      const trigger = document.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')
      trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      trigger?.click()
      await settle()
    }
  })
}

const UNPICKED: Current = { model: 'gemini-4-carbon', defaulted: ['model'] }

/** A new chat with no model picked starts on the settings' model and level. */
export const unpickedSettingsDefault = picker(UNPICKED, true)

/** An idle chat that picked Neon and ran at Medium resumes there. */
export const restingAfterRun = picker(
  {
    model: 'gemini-4-neon',
    effort: 'medium',
    defaulted: ['effort'],
    acceptedInputSources: { model: 'saved' }
  },
  false
)

/** A picked model that has not started yet: agy chooses the level when it opens. */
export const pickedNotStarted = picker(
  { model: 'gemini-4-neon', defaulted: [], acceptedInputSources: { model: 'saved' } },
  true
)
