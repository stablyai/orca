import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { NativeChatSessionOptionPickers } from './NativeChatSessionOptionPickers'
import { getAgentSessionOptionCatalog } from '../../../../../../../shared/agent-session/options/agent-session-option-catalog'
import {
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../../../../../../../shared/agent-session/options/structured-agent-session-options'
import { structuredAgentSessionShownSnapshot } from '../../../../../../../shared/agent-session/options/view/structured-agent-session-option-view'
import type { AgentSessionOptionsResult } from '../../../../../../../shared/agent-session/options/protocol/agent-session-options-result'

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
  }
]

/** The host's answer for a chat: its saved model, the level its resume cursor names once it ran
 *  (shown, not sent), and whether it has started. */
function picker(model: string | undefined, ran: string | undefined, neverStarted: boolean) {
  const seed = getAgentSessionOptionCatalog('antigravity')!
  const state = applyStructuredAgentSessionOptions(
    createStructuredAgentSessionOptionState('antigravity', seed),
    seed,
    {
      models: MODELS,
      current: {
        model: model ?? 'gemini-4-carbon',
        ...(ran ? { effort: ran } : {}),
        defaulted: [...(model ? [] : ['model' as const]), ...(ran ? ['effort' as const] : [])],
        acceptedInputSources: model ? { model: 'saved' } : {}
      },
      sessionNeverStarted: neverStarted
    },
    { newLaunch: neverStarted }
  )
  const snapshot = structuredAgentSessionShownSnapshot(state)
  return defineFixture({
    width: 420,
    render: () => (
      <div className="flex min-h-[420px] items-end bg-background p-4">
        <NativeChatSessionOptionPickers
          surface={{
            getSnapshot: () => snapshot,
            subscribe: () => () => {},
            setOption: async () => ({ snapshot }),
            invokeAction: async () => ({ snapshot })
          }}
          isWorking={false}
          snapshot={snapshot}
        />
      </div>
    ),
    interact: async () => {
      const trigger = document.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')
      trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      trigger?.click()
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  })
}

/** A new chat with no model picked starts on the settings' model and level. */
export const unpickedSettingsDefault = picker(undefined, undefined, true)

/** An idle chat that picked Neon and ran at Medium resumes there. */
export const restingAfterRun = picker('gemini-4-neon', 'medium', false)

/** A picked model that has not started yet: agy chooses the level when it opens. */
export const pickedNotStarted = picker('gemini-4-neon', undefined, true)
