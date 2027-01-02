import { useAppStore } from '@/store/index'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { FeedbackUpdatePromptDialog } from './FeedbackUpdatePromptDialog'
import { SidebarFeedbackDialog } from './SidebarFeedbackDialog'

const noop = (): void => {}
// The feedback dialog saves the draft before opening the prompt.
const seedSavedText = (): void => localStorage.setItem('orca.feedbackDraftAcrossUpdate', 'Draft')

export const overFeedback = defineFixture({
  width: 720,
  store: {
    updateStatus: { state: 'available', version: '1.4.246', changelog: null },
    feedbackDraft: {
      feedback: 'Terminal tabs flicker after waking from sleep.',
      submitAnonymously: false
    }
  },
  render: () => (
    <div className="h-[760px]">
      <SidebarFeedbackDialog open onOpenChange={noop} />
    </div>
  ),
  interact: async () => {
    const send = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Send')
    send?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})

export const downloading = defineFixture({
  width: 480,
  setup: seedSavedText,
  store: { updateStatus: { state: 'downloading', version: '1.4.246', percent: 42 } },
  render: () => (
    <div className="h-[260px]">
      <FeedbackUpdatePromptDialog
        hasImages={false}
        onSendAnyway={noop}
        onUpdateCard={noop}
        onClose={noop}
      />
    </div>
  )
})

export const readyWithScreenshots = defineFixture({
  width: 480,
  setup: seedSavedText,
  store: { updateStatus: { state: 'downloaded', version: '1.4.246' } },
  render: () => (
    <div className="h-[260px]">
      <FeedbackUpdatePromptDialog
        hasImages
        onSendAnyway={noop}
        onUpdateCard={noop}
        onClose={noop}
      />
    </div>
  )
})

export const updateStopped = defineFixture({
  width: 480,
  store: { updateStatus: { state: 'downloading', version: '1.4.246', percent: 42 } },
  render: () => (
    <div className="h-[260px]">
      <FeedbackUpdatePromptDialog
        hasImages={false}
        onSendAnyway={noop}
        onUpdateCard={noop}
        onClose={noop}
      />
    </div>
  ),
  interact: async () => {
    useAppStore.setState({
      updateStatus: { state: 'error', message: 'Download failed', version: '1.4.246' }
    })
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})
