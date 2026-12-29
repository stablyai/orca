import { useState } from 'react'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import {
  summarizeContextUsage,
  type NativeChatContextUsageSummary
} from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { NativeChatContextUsageRing } from './NativeChatContextUsageRing'
import type { NativeChatAutoCompactWindow } from './use-structured-agent-session-auto-compact-window'

const reported = {
  usedTokens: 607_700,
  windowTokens: 1_000_000,
  percentage: 61,
  estimated: false,
  categories: [
    { name: 'System prompt', tokens: 4_100 },
    { name: 'System tools', tokens: 8_900 },
    { name: 'MCP tools (deferred)', tokens: 542_000, deferred: true as const },
    { name: 'System tools (deferred)', tokens: 17_000, deferred: true as const },
    { name: 'Memory files', tokens: 5_700 },
    { name: 'Messages', tokens: 589_000 },
    { name: 'Free space', tokens: 359_300 },
    { name: 'Autocompact buffer', tokens: 33_000 }
  ]
}
const usage = summarizeContextUsage(reported)

/** Well under every offered window, so no size warns. */
const lightUsage = summarizeContextUsage({
  ...reported,
  usedTokens: 209_700,
  percentage: 21,
  categories: reported.categories.map((row) =>
    row.name === 'Messages'
      ? { ...row, tokens: 191_000 }
      : row.name === 'Free space'
        ? { ...row, tokens: 757_300 }
        : row
  )
})

export const deferredTools = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-96 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing usage={usage} />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')?.click()
  }
})

const localizedBreakdown = summarizeContextUsage({
  usedTokens: 400,
  windowTokens: 1_000,
  percentage: 40,
  estimated: false,
  categories: [
    { id: 'free_space', name: 'Free space', tokens: 600 },
    { id: 'messages', name: 'Messages', tokens: 300 },
    { name: 'Provider detail', tokens: 100 },
    { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 75, deferred: true }
  ]
})

export const localizedZh = defineFixture({
  ...deferredTools,
  render: () => (
    <div className="flex h-96 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing usage={localizedBreakdown} />
    </div>
  ),
  interact: async (frame) => {
    await setRendererUiLanguage('zh')
    await deferredTools.interact?.(frame)
  }
})

export const percentOnly = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-40 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={summarizeContextUsage({
          usedTokens: null,
          windowTokens: null,
          percentage: 37,
          estimated: false,
          categories: []
        })}
      />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')?.click()
  }
})

function autoCompactFixture(
  control: Partial<NativeChatAutoCompactWindow>,
  shown = lightUsage,
  language: 'en' | 'zh' = 'en'
): ComponentFixture {
  return defineFixture({
    width: 360,
    render: () => <AutoCompactFixture control={control} usage={shown} />,
    interact: async (frame) => {
      await setRendererUiLanguage(language)
      await deferredTools.interact?.(frame)
    }
  })
}

function AutoCompactFixture({
  control,
  usage
}: {
  control: Partial<NativeChatAutoCompactWindow>
  usage: NativeChatContextUsageSummary
}): React.JSX.Element {
  const [value, setValue] = useState(control.value ?? 'default')
  return (
    <div className="flex h-[36rem] items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={usage}
        autoCompactWindow={{
          sessionId: 'fixture',
          environmentOverride: false,
          writable: true,
          saving: false,
          pick: setValue,
          ...control,
          value
        }}
      />
    </div>
  )
}

export const autoCompactDefault = autoCompactFixture({})
export const autoCompact600k = autoCompactFixture({ value: '600000' })
export const autoCompactCustom500k = autoCompactFixture({ value: '500000', saving: true })
export const autoCompactAlreadyFull = autoCompactFixture({ value: '600000' }, usage)
export const autoCompactEnvironmentOverride = autoCompactFixture({ environmentOverride: true })
export const autoCompactZh = autoCompactFixture({ value: '600000' }, usage, 'zh')
