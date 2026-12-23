import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import { nativeChatAppearanceStyle } from '../appearance/native-chat-appearance-style'
import { PairedServerAskCardView } from './NativeChatPairedServerAskStack'
import type { PairedServerAskDecision } from './use-paired-server-ask-decisions'

/** A paired server's prompts above the message box, whose edges they share. */
function lane(serverNames: string[], submitting?: PairedServerAskDecision): React.JSX.Element {
  return (
    <div
      className="native-chat-appearance bg-chat-pane pt-40"
      style={nativeChatAppearanceStyle({})}
    >
      {serverNames.map((serverName) => (
        <PairedServerAskCardView
          key={serverName}
          card={{
            kind: 'server_access',
            messageId: serverName,
            environmentId: serverName,
            serverName,
            botId: 'release-bot',
            rootSession: '',
            from: { label: serverName, sender: null },
            subject: '',
            body: '',
            createdAt: '2026-11-22 10:00:00'
          }}
          botName="Release bot"
          submitting={submitting}
          onDecide={() => {}}
        />
      ))}
      <div data-composer-field="" className="@container/composer-field">
        <div className="native-chat-composer-gutter pt-2 pb-4">
          <div
            data-fixture-composer=""
            className="mx-auto h-18 max-w-(--chat-content-max-width) rounded-xl border border-chat-composer-border bg-chat-composer-surface px-3.5 py-2.5 text-sm text-chat-foreground-faint shadow-xs"
          >
            Message Codex
          </div>
        </div>
      </div>
    </div>
  )
}

const openInfo = (frame: HTMLElement): void =>
  frame.querySelector<HTMLElement>('[aria-haspopup="dialog"]')?.click()

const at = (pane: number, serverName: string, interact?: typeof openInfo): ComponentFixture =>
  defineFixture({ width: pane + 32, render: () => lane([serverName]), interact })
const LONG_NAME = 'engineering-build-server-frankfurt-02'
export const card = at(760, 'dev-linux')
export const cardMedium = at(608, 'dev-linux')
export const cardNarrow = at(340, 'dev-linux')
export const info = at(760, 'dev-linux', openInfo)
export const infoMedium = at(608, 'dev-linux', openInfo)
export const infoNarrow = at(340, 'dev-linux', openInfo)
export const longName = at(608, LONG_NAME)
export const longNameNarrow = at(340, LONG_NAME, openInfo)
const both = ['dev-linux', 'build-box']
export const twoPrompts = defineFixture({ width: 640, render: () => lane(both) })
export const sending = defineFixture({ width: 640, render: () => lane(['dev-linux'], 'once') })
