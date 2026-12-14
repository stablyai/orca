import type { NativeChatAppearanceSettings } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NativeChatTranscriptColumn } from '../NativeChatTranscriptColumn'
import {
  NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
  nativeChatAppearanceStyle
} from './native-chat-appearance-style'
import { RealComposer } from '../tools/tasks/dock/worker-dock-stack-fixture'

function WideChatPreview({
  appearance
}: {
  appearance: NativeChatAppearanceSettings
}): React.JSX.Element {
  const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  const label =
    appearance.width === 'wide'
      ? `Wide (${appearance.wideWidth ?? 960}px)`
      : appearance.width === 'full'
        ? 'Full'
        : 'Comfortable'
  return (
    <div
      data-native-chat-root=""
      className={`${NATIVE_CHAT_APPEARANCE_ROOT_CLASS} flex w-[1240px] flex-col gap-5 py-4`}
      style={nativeChatAppearanceStyle({ theme, nativeChatAppearance: appearance })}
    >
      <div className="px-3">
        <NativeChatTranscriptColumn>
          <div className="ml-auto max-w-[82%] rounded-xl border border-chat-user-border bg-chat-user-surface px-3.5 py-2.5 text-sm text-chat-foreground-strong">
            Compare how prose lines and the composer align on a wide monitor with {label}.
          </div>
          <div className="native-chat-markdown space-y-2 text-sm text-chat-foreground">
            <p>
              With a custom max width, long architectural explanations, inline code references like{' '}
              <code className="rounded border border-chat-inline-code-border bg-chat-inline-code-surface px-1 py-0.5 font-mono text-chat-code text-chat-foreground">
                --chat-content-max-width
              </code>
              , and multi-column responses breathe comfortably on wide monitors without stretching
              edge-to-edge across the entire viewport.
            </p>
          </div>
        </NativeChatTranscriptColumn>
      </div>
      <RealComposer />
    </div>
  )
}

function wideScene(appearance: NativeChatAppearanceSettings) {
  return defineFixture({
    render: () => <WideChatPreview appearance={appearance} />,
    interact: async () => {
      await setRendererUiLanguage('en')
    }
  })
}

export const wideDefault960 = wideScene({ width: 'wide', wideWidth: 960 })
export const wideCustom1200 = wideScene({ width: 'wide', wideWidth: 1200 })
