import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { NativeChatRunLocationPicker } from './NativeChatRunLocationPicker'

function ComposerFrame({ agent }: { agent: string }): React.JSX.Element {
  return (
    <div className="native-chat-appearance flex min-h-[230px] flex-col justify-end bg-chat-pane p-4">
      <div className="flex min-h-11 items-center rounded-xl border border-chat-composer-border bg-chat-composer-surface px-2.5 py-2 shadow-xs">
        <NativeChatRunLocationPicker
          harnessSwitch={{
            activeAgent: agent,
            pendingSwitch: null,
            selectedAgent: agent,
            switching: false,
            entries: [],
            switchTo: async () => true
          }}
        />
      </div>
    </div>
  )
}

async function openMenu(frame: HTMLElement): Promise<void> {
  const trigger = frame.querySelector('[aria-haspopup="menu"]')
  trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  await new Promise((resolve) => setTimeout(resolve, 300))
}

export const claudeInCloud = defineFixture({
  width: 420,
  interact: openMenu,
  render: () => <ComposerFrame agent="claude-cloud" />
})

/** Codex can't send file changes back from its cloud, so its text differs. */
export const codexInCloud = defineFixture({
  width: 420,
  interact: openMenu,
  render: () => <ComposerFrame agent="codex-cloud" />
})

/** An agent whose vendor runs no chats for Orca offers no choice. */
export const noCloud = defineFixture({
  width: 420,
  render: () => <ComposerFrame agent="cursor" />
})
