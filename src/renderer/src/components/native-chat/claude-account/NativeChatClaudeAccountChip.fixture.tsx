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
    kind: {
      type: 'select',
      currentValue: 'opus',
      choices: [{ value: 'opus', label: 'Opus 5.5' }]
    }
  }
]
const surface: SessionOptionsSurface = {
  getSnapshot: () => snapshot,
  subscribe: () => noop,
  setOption: async () => ({ snapshot }),
  invokeAction: async () => ({ snapshot })
}

// Two accounts whose emails share a local part, with no saved labels.
const sameNameA = {
  kind: 'managed',
  accountId: 'a',
  email: 'name@team-a.example.test'
} as const
const sameNameB = {
  kind: 'managed',
  accountId: 'b',
  email: 'name@team-b.example.test'
} as const

type ChipAccount = NativeChatClaudeAccountChipProps['account']

function ComposerRow({ account }: { account: ChipAccount }): React.JSX.Element {
  return (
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
  )
}

/** One composer per account. A single chip opens its tooltip; several are compared side by
 *  side, so no tooltip covers the next one. */
function chipFixture(...accounts: ChipAccount[]) {
  return defineFixture({
    width: 560,
    store: { settings: getDefaultSettings('/home/fixture') },
    render: () => (
      <div className="flex flex-col gap-2 pb-24">
        {accounts.map((account) => (
          <ComposerRow key={JSON.stringify(account.runsOn)} account={account} />
        ))}
      </div>
    ),
    interact: async (frame) => {
      await paint()
      if (accounts.length > 1) {
        // Each chip's domain must be on screen, whole, inside its chip, and read apart.
        const tails = [...frame.querySelectorAll<HTMLElement>('[data-claude-account-tail]')]
        const shown = tails.map((tail) => {
          const chip = tail.closest('button')?.getBoundingClientRect()
          const box = tail.getBoundingClientRect()
          if (
            !chip ||
            !tail.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
            box.right > chip.right ||
            tail.scrollWidth > tail.clientWidth
          ) {
            throw new Error("Each account chip must show its email's whole domain")
          }
          return tail.textContent
        })
        if (shown.length !== accounts.length || new Set(shown).size !== accounts.length) {
          throw new Error('Each account chip must read differently')
        }
        return
      }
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

export const mismatchPinned = chipFixture({
  status: 'ok',
  runsOn: work,
  history: personal,
  mismatch: true,
  pin: { accountId: 'work', saved: true }
})

// Without labels, each chip keeps its email's domain whole, so the two accounts read apart.
export const sameLocalPart = chipFixture(
  { status: 'ok', runsOn: sameNameA, history: null, mismatch: false },
  { status: 'ok', runsOn: sameNameB, history: null, mismatch: false }
)
