import { useLayoutEffect } from 'react'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { nativeChatCustomBackground } from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { applyChatBackground } from '@/app-shell/appearance/chat-background-paint'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from '../../../native-chat/appearance/native-chat-appearance-style'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { ChatBackgroundSetting } from './ChatBackgroundSetting'

function ChatBackgroundPreview({
  backgroundDark,
  backgroundLight
}: {
  backgroundDark?: string
  backgroundLight?: string
}): React.JSX.Element {
  const dark = document.documentElement.classList.contains('dark')
  const appearance = { backgroundDark, backgroundLight }
  const settings = { ...getDefaultSettings('/home/fixture'), nativeChatAppearance: appearance }
  const color = nativeChatCustomBackground(appearance, dark ? 'dark' : 'light')
  useLayoutEffect(() => {
    applyChatBackground(color)
    return () => applyChatBackground(undefined)
  }, [color])
  return (
    <div className="space-y-3">
      <SettingsGroup>
        <ChatBackgroundSetting settings={settings} onChange={() => {}} />
      </SettingsGroup>
      <div
        className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} rounded-lg border border-border px-5 py-4`}
        style={nativeChatAppearanceStyle(settings)}
      >
        <div className="ml-auto w-fit rounded-lg border border-chat-user-border bg-chat-user-surface px-3 py-2 text-chat-foreground-strong">
          Rename the sidebar section and keep the tests green.
        </div>
        <p className="mt-3 text-chat-foreground">
          Renamed it in the sidebar and settings search. The copy tests still pass, and the
          screenshots are in the PR description.
        </p>
      </div>
    </div>
  )
}

export const themeColor = defineFixture({
  width: 720,
  render: () => <ChatBackgroundPreview />
})

export const customColor = defineFixture({
  width: 720,
  render: () => <ChatBackgroundPreview backgroundDark="#1a2433" backgroundLight="#faede9" />
})

export const mismatchedColor = defineFixture({
  width: 720,
  render: () => <ChatBackgroundPreview backgroundDark="#f4f1ea" backgroundLight="#1a2433" />
})
