import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatComposerActions } from './NativeChatComposerActions'
import type { NativeChatPromptEnhanceControl } from './NativeChatPromptEnhanceButton'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../shared/native-chat/input/native-chat-session-options'

const DRAFT = 'Split the settings migration into its own commit'

const MODEL: SessionOptionDescriptor[] = [
  {
    id: 'model',
    label: 'Model',
    category: 'model',
    kind: {
      type: 'select',
      currentValue: 'gpt-5.4',
      choices: [{ value: 'gpt-5.4', label: 'GPT-5.4' }]
    },
    valueSource: 'reported',
    transport: 'agent-session',
    settable: true
  }
]
const SURFACE: SessionOptionsSurface = {
  getSnapshot: () => MODEL,
  setOption: async () => ({ snapshot: MODEL }),
  invokeAction: async () => ({ snapshot: MODEL }),
  subscribe: () => () => {}
}

const noop = (): void => {}

function control(
  mode: NativeChatPromptEnhanceControl['mode'],
  extra?: Partial<NativeChatPromptEnhanceControl>
): NativeChatPromptEnhanceControl {
  return { mode, disabled: false, activate: noop, ...extra }
}

/** The real actions row over a typed draft, so the button sits where a chat puts it. */
function ActionsRow({
  promptEnhancement
}: {
  promptEnhancement: NativeChatPromptEnhanceControl
}): React.JSX.Element {
  return (
    <div className="native-chat-appearance p-4">
      <div className="rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5 shadow-xs">
        <div className="px-2 py-1 text-sm text-chat-foreground-strong">{DRAFT}</div>
        <NativeChatComposerActions
          attachDisabled={false}
          dictationDisabled={false}
          sendDisabled={false}
          isWorking={false}
          hasDraft
          isDictating={false}
          isDictationHoldMode={false}
          onAttach={noop}
          onDictationToggle={noop}
          onDictationHoldStart={noop}
          onDictationHoldEnd={noop}
          onSend={noop}
          sessionOptionsSurface={SURFACE}
          sessionOptionsSnapshot={MODEL}
          promptEnhancement={promptEnhancement}
          agent="codex"
        />
      </div>
    </div>
  )
}

/** The resting control: sparkles, left of the model picker. */
export const resting = defineFixture({
  width: 520,
  render: () => <ActionsRow promptEnhancement={control('enhance')} />
})

/** A rewrite in flight: the same slot becomes the cancel affordance. */
export const running = defineFixture({
  width: 520,
  render: () => <ActionsRow promptEnhancement={control('loading')} />
})

/** After a rewrite lands: the slot offers to put the original draft back. */
export const undo = defineFixture({
  width: 520,
  render: () => <ActionsRow promptEnhancement={control('undo')} />
})

/** A draft it will not rewrite stays visible but inert, and the tooltip says why. */
export const refused = defineFixture({
  width: 520,
  render: () => (
    <ActionsRow
      promptEnhancement={control('enhance', {
        disabled: true,
        reason: 'Prompt enhancement supports plain text without mentions, commands, or attachments.'
      })}
    />
  )
})
