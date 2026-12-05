import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatPickerMenu } from './NativeChatAutocompleteMenus'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { sessionReportedSkills } from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import {
  buildNativeChatPickerItems,
  type NativeChatPickerItem
} from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'

const STANDARD_ITEMS: NativeChatPickerItem[] = [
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

const connecting = 'Connecting… its skills appear once it’s ready.'
const needsSignIn = 'Needs sign-in. Sign in from /mcp to use its skills.'

// The rows a Claude chat reports for its MCP servers' skills, through the picker's own merge.
const MCP_SKILL_ITEMS = buildNativeChatPickerItems(
  [],
  [],
  '',
  '/',
  sessionReportedSkills([
    {
      name: 'team-skills:code-review',
      kind: 'skill',
      description: 'Review code with the team checklist.'
    },
    {
      name: 'team-skills:release-notes',
      kind: 'skill',
      description: 'Draft release notes from merged PRs.'
    },
    {
      name: 'security:code-review',
      kind: 'skill',
      description: 'Review code for security issues.'
    },
    { name: 'design-docs:', kind: 'skill', description: connecting, unavailableReason: connecting },
    { name: 'linear:', kind: 'skill', description: needsSignIn, unavailableReason: needsSignIn }
  ])
)

function CommandMenu({
  invertedAccent = false,
  items = STANDARD_ITEMS
}: {
  invertedAccent?: boolean
  items?: NativeChatPickerItem[]
}) {
  // The menu opens upward into the room above it, so a longer list gets more.
  const room = items.length > 3 ? 'pt-72' : 'pt-40'
  return (
    <div
      className={`native-chat-appearance bg-chat-canvas p-4 ${room}`}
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
            items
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

export const mcpSkills = defineFixture({
  width: 560,
  render: () => <CommandMenu items={MCP_SKILL_ITEMS} />
})
