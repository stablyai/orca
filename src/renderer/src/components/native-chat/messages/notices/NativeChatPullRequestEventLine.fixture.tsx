import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { DEFAULT_PR_WATCH_EVENTS } from '../../../../../../shared/settings/pr-watch-settings'
import { NativeChatPullRequestEventLine } from './NativeChatPullRequestEventLine'
import { NativeChatOpenedPullRequestCard } from '../../tools/pull-requests/NativeChatOpenedPullRequestCard'

// Journal keys percent-encode the line's client message id, as the host writes them.
const MESSAGE_ID = 'orca:pr-event%3Agithub.com%2Fstablyai%2Forca%233%3A8d5f74b3c0e1d2f3%3A1'
const AT = Date.parse('2026-11-18T18:20:00Z')
const LONG_MESSAGE_ID =
  'orca:pr-event%3Agithub.com%2Fstablyai%2Fsome-very-long-repository-name%2312345%3Aabc1234def5678%3A1'

// Keyboard focus reveals the inline row action without needing a pointer in headless shots.
function focusInlineAction(frame: HTMLElement): void {
  frame.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
  const button =
    frame.querySelector<HTMLButtonElement>('button[aria-label="Don\'t show CI result lines"]') ??
    [...frame.querySelectorAll<HTMLButtonElement>('button')].find((el) =>
      el.textContent?.includes('Stop waking agents on PR updates')
    )
  button?.focus()
}

function seedPrWatch(
  mode: 'wake' | 'show' | 'off',
  extra: { migratedFromLegacyHide?: boolean } = {}
): void {
  const current = useAppStore.getState().settings
  if (!current) {
    return
  }
  useAppStore.setState({
    settings: {
      ...current,
      nativeChatCiResultLines: mode !== 'off',
      prWatch: { mode, events: { ...DEFAULT_PR_WATCH_EVENTS }, ...extra }
    }
  })
}

export const failingBesideOpenedCard = defineFixture({
  width: 560,
  setup: () => seedPrWatch('wake'),
  render: () => (
    <div className="space-y-2">
      <NativeChatOpenedPullRequestCard
        pullRequests={[
          {
            provider: 'github',
            url: 'https://github.com/stablyai/orca/pull/3',
            slug: { owner: 'stablyai', repo: 'orca' },
            number: 3
          }
        ]}
      />
      <NativeChatPullRequestEventLine
        block={{ type: 'text', text: 'CI failing on orca#3 at 8d5f74b', tone: 'failure' }}
        messageId={MESSAGE_ID}
        timestamp={AT}
      />
    </div>
  )
})

export const wakeStopShown = defineFixture({
  width: 560,
  setup: () => seedPrWatch('wake'),
  render: () => (
    <NativeChatPullRequestEventLine
      block={{ type: 'text', text: 'CI failing on orca#3 at 8d5f74b', tone: 'failure' }}
      messageId={MESSAGE_ID}
      timestamp={AT}
    />
  ),
  interact: focusInlineAction
})

export const greenHideShown = defineFixture({
  width: 560,
  setup: () => seedPrWatch('show'),
  render: () => (
    <NativeChatPullRequestEventLine
      block={{ type: 'text', text: 'CI green on orca#3 at 8d5f74b', tone: 'success' }}
      messageId={MESSAGE_ID}
      timestamp={AT}
    />
  ),
  interact: focusInlineAction
})

export const narrowLongHideShown = defineFixture({
  width: 340,
  setup: () => seedPrWatch('show'),
  render: () => (
    <NativeChatPullRequestEventLine
      block={{
        type: 'text',
        text: 'CI failing on some-very-long-repository-name#12345 at abc1234',
        tone: 'failure'
      }}
      messageId={LONG_MESSAGE_ID}
      timestamp={AT}
    />
  ),
  interact: focusInlineAction
})

export const priorHideUpgradeTip = defineFixture({
  width: 560,
  setup: () => seedPrWatch('wake', { migratedFromLegacyHide: true }),
  render: () => (
    <NativeChatPullRequestEventLine
      block={{ type: 'text', text: 'CI failing on orca#3 at 8d5f74b', tone: 'failure' }}
      messageId={MESSAGE_ID}
      timestamp={AT}
    />
  ),
  interact: focusInlineAction
})
