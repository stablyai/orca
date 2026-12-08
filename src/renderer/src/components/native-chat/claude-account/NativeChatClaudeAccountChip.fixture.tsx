import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatComposerActions } from '../composer/controls/NativeChatComposerActions'
import type { NativeChatClaudeAccountChipProps } from './NativeChatClaudeAccountChip'

const noop = (): void => {}
const paint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

const work = {
  kind: 'managed',
  accountId: 'work',
  email: 'work@example.test',
  displayName: 'work'
} as const
const personal = {
  kind: 'managed',
  accountId: 'personal',
  email: 'personal@example.test',
  displayName: 'personal'
} as const

const snapshot: SessionOptionDescriptor[] = [
  {
    id: 'model',
    label: 'Model',
    category: 'model',
    transport: 'agent-session',
    valueSource: 'applied',
    settable: true,
    kind: { type: 'select', currentValue: 'opus', choices: [{ value: 'opus', label: 'Opus 5.5' }] }
  }
]
const surface: SessionOptionsSurface = {
  getSnapshot: () => snapshot,
  subscribe: () => noop,
  setOption: async () => ({ snapshot }),
  invokeAction: async () => ({ snapshot })
}

function chipFixture(account: NativeChatClaudeAccountChipProps['account']) {
  return defineFixture({
    width: 560,
    store: { settings: getDefaultSettings('/home/fixture') },
    render: () => (
      <div className="pb-24">
        <div
          data-composer-field
          className="native-chat-appearance rounded-xl border border-chat-composer-border bg-chat-composer-surface p-1.5"
        >
          <NativeChatComposerActions
            attachDisabled={false}
            dictationDisabled
            sendDisabled={false}
            isWorking={false}
            isDictating={false}
            isDictationHoldMode={false}
            onAttach={noop}
            onDictationToggle={noop}
            onDictationHoldStart={noop}
            onDictationHoldEnd={noop}
            onSend={noop}
            sessionOptionsSurface={surface}
            sessionOptionsSnapshot={snapshot}
            claudeAccount={{ account, target: { kind: 'local' } }}
            agent="claude"
          />
        </div>
      </div>
    ),
    interact: async (frame) => {
      await paint()
      const chip = frame.querySelector<HTMLButtonElement>(
        '[data-composer-control="claude-account"] button'
      )
      if (!chip) {
        throw new Error('The composer must show the Claude account chip')
      }
      // Tooltips open on keyboard focus only; the screenshot carries the description.
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
      chip.focus()
      for (let attempt = 0; attempt < 60; attempt += 1) {
        await paint()
        if (document.querySelector('[data-slot="tooltip-content"]')) {
          return
        }
      }
      throw new Error('The account chip must explain itself on keyboard focus')
    }
  })
}

export const newChat = chipFixture({
  status: 'ok',
  runsOn: work,
  history: null,
  mismatch: false
})

export const mismatch = chipFixture({
  status: 'ok',
  runsOn: work,
  history: personal,
  mismatch: true
})
