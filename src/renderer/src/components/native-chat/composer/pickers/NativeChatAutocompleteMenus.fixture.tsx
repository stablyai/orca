import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatPickerMenu } from './NativeChatAutocompleteMenus'
import type { NativeChatPickerItem } from '#shared/native-chat/input/composer/native-chat-picker-items'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'

const ITEMS: NativeChatPickerItem[] = [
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
  },
  {
    kind: 'skill',
    id: 'skill:cartographer',
    name: 'cartographer',
    token: '/cartographer',
    displayName: 'Картограф',
    description: 'Map the codebase',
    sources: []
  }
]

const repoSource = {
  sourceKind: 'repo' as const,
  skillFilePath: '/repo/.claude/skills/release-notes/SKILL.md'
}
const TOP_ITEMS: NativeChatPickerItem[] = [
  {
    kind: 'skill',
    id: 'skill:release-notes',
    name: 'release-notes-for-every-supported-desktop-and-phone-platform',
    token: '/release-notes-for-every-supported-desktop-and-phone-platform',
    description: 'Collect merged changes and write the release notes in the house style',
    argumentHint: '[version]',
    sources: [repoSource]
  },
  {
    kind: 'command',
    id: 'model',
    name: 'model',
    token: '/model',
    description: 'Switch the model',
    skillCollision: false
  }
]

function CommandMenu({
  invertedAccent = false,
  items = ITEMS,
  topCount,
  prefix = '/'
}: {
  invertedAccent?: boolean
  items?: NativeChatPickerItem[]
  topCount?: number
  prefix?: '/' | '$'
}) {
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
            triggerKey: `${prefix}:0`,
            prefix,
            dispatchable: true,
            grouped: false,
            commandsEnabled: true,
            skillsEnabled: true,
            skillStatus: 'ready',
            items,
            topCount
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

export const mostUsed = defineFixture({
  width: 560,
  render: () => <CommandMenu items={[...TOP_ITEMS, ...ITEMS]} topCount={2} />
})

export const mostUsedNarrow = defineFixture({
  width: 300,
  render: () => <CommandMenu items={[...TOP_ITEMS, ...ITEMS]} topCount={2} />
})

export const mostUsedSkillsOnly = defineFixture({
  width: 560,
  render: () => (
    <CommandMenu
      prefix="$"
      items={[TOP_ITEMS[0], ...ITEMS.filter((item) => item.kind === 'skill')]}
      topCount={1}
    />
  )
})
