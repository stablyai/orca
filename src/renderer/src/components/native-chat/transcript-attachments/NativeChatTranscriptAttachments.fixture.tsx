import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStoreKey } from '../../../store/use-app-store-keys'
import { useNativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'
import { NativeChatComposer } from '../composer/NativeChatComposer'
import { NativeChatEmptyState } from '../host-access/NativeChatEmptyState'
import type { AiVaultSession } from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { aiVaultSessionAt } from '../../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { NativeChatTranscriptChipList } from './NativeChatTranscriptAttachments'

const TITLES: [string, AiVaultSession['agent']][] = [
  ['Fix flaky checkout test', 'claude'],
  ['Refactor settings search', 'codex'],
  ['Investigate slow startup', 'claude'],
  ['Release notes for 1.5', 'codex'],
  ['Migrate icons to lucide', 'claude'],
  ['SSH reconnect backoff', 'gemini'],
  ['Windows path quoting bug', 'claude']
]

const SESSIONS = TITLES.map(([title, agent], index) => ({
  ...aiVaultSessionAt(`/work/orca-${index}`),
  title,
  agent
}))

// Never settles, so the clicked chip stays in its busy state for the shot.
const attachFixture = () => new Promise<void>(() => {})

function NewChatPane({ chips }: { chips: boolean }) {
  const settings = useAppStoreKey('settings')
  const appearance = useNativeChatAppearanceStyle(settings)
  return (
    <div
      className="native-chat-appearance bg-chat-canvas flex min-h-0 w-full flex-col overflow-hidden"
      style={{ ...appearance, height: 420 }}
    >
      <div className="relative flex min-h-0 flex-1 flex-col">
        <NativeChatEmptyState
          kind="empty"
          agent="claude"
          footer={
            chips ? (
              <NativeChatTranscriptChipList sessions={SESSIONS} attach={attachFixture} />
            ) : null
          }
        />
      </div>
      <NativeChatComposer
        terminalTabId="fixture-transcripts"
        paneKey="fixture-transcripts"
        targetPtyId="fixture-transcripts"
        agent="claude"
      />
    </div>
  )
}

const pane = (chips: boolean, interact?: (frame: HTMLElement) => void | Promise<void>) =>
  defineFixture({ width: 760, render: () => <NewChatPane chips={chips} />, interact })

const clickButton = (frame: HTMLElement, label: RegExp) =>
  [...frame.querySelectorAll('button')].find((button) => label.test(button.textContent ?? ''))

export const settingOff = pane(false)
export const settingOn = pane(true)
export const expanded = pane(true, (frame) => clickButton(frame, /more/)?.click())
export const attaching = pane(true, (frame) => clickButton(frame, /checkout/)?.click())
