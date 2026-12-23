import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatPickerMenu } from './NativeChatAutocompleteMenus'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { structuredSessionSlashCommands } from '../../../../../../shared/agent-session/view/structured-agent-session-slash-menu'
import { buildNativeChatPickerItems } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'

function CommandMenu({ invertedAccent = false }: { invertedAccent?: boolean }) {
  return (
    <div
      className="native-chat-appearance bg-chat-canvas p-4 pt-40"
      style={{
        ...nativeChatAppearanceStyle({}),
        ...(invertedAccent
          ? { '--accent': 'var(--foreground)', '--accent-foreground': 'var(--background)' }
          : {})
      }}
    >
      <div className="relative h-6">
        <NativeChatPickerMenu
          autocomplete={{
            mode: 'slash',
            query: '',
            triggerKey: '/:0',
            prefix: '/',
            dispatchable: true,
            grouped: false,
            commandsEnabled: true,
            skillsEnabled: true,
            skillStatus: 'ready',
            items: [
              {
                kind: 'command',
                id: 'compact',
                name: 'compact',
                token: '/compact',
                description: 'Summarize conversation context',
                argumentHint: '<instructions>',
                skillCollision: false
              },
              {
                kind: 'command',
                id: 'clear',
                name: 'clear',
                token: '/clear',
                description: 'Clear conversation context',
                skillCollision: false
              },
              {
                kind: 'skill',
                id: 'skill:demo',
                name: 'demo',
                token: '/demo',
                description: 'Plan or implement a change',
                argumentHint: '[plan|implement] [ref ...]',
                sources: []
              }
            ]
          }}
          activeIndex={0}
          listboxId="command-menu"
          onChoose={() => {}}
          onRetry={() => {}}
        />
      </div>
    </div>
  )
}

export const standard = defineFixture({ width: 560, render: () => <CommandMenu /> })

export const invertedAccent = defineFixture({
  width: 560,
  render: () => <CommandMenu invertedAccent />
})

export const codexTerminalCommands = defineFixture({
  width: 560,
  render: () => (
    <div
      className="native-chat-appearance bg-chat-canvas p-4 pt-80"
      style={nativeChatAppearanceStyle({})}
    >
      <div className="relative h-6">
        <NativeChatPickerMenu
          autocomplete={{
            mode: 'slash',
            query: 'permissions',
            triggerKey: '/:0',
            prefix: '/',
            dispatchable: true,
            grouped: false,
            commandsEnabled: true,
            skillsEnabled: true,
            skillStatus: 'ready',
            items: buildNativeChatPickerItems(
              structuredSessionSlashCommands('codex', ['clear', 'compact'], [], {
                compactInstructions: false,
                interactionModeSupported: true,
                mcpPanel: true
              }),
              [],
              'permissions',
              '$'
            )
          }}
          activeIndex={0}
          listboxId="codex-command-menu"
          onChoose={() => {}}
          onRetry={() => {}}
        />
      </div>
    </div>
  )
})
