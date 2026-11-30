import { defineFixture } from '../../../../component-fixtures/component-fixture'
import html from '../../../../../../../examples/native-chat/inline-review.html?raw'
import { NativeChatInteractiveVisual } from './NativeChatInteractiveVisual'
import { NativeChatVisualFrame } from './NativeChatVisualFrame'

const owner = {
  target: { kind: 'local' as const },
  sessionId: 'sample-inline-review',
  worktreeId: 'sample-workspace'
}
const document = { html, revision: 'sample-v1', path: '/sample/inline-review.html' }
const themeScope = { current: null }
const retire = (): void => {}

async function loaded(frame: HTMLElement): Promise<void> {
  const visual = frame.querySelector('iframe')?.parentElement
  if (!visual) {
    throw new Error('Visual frame missing')
  }
  await new Promise<void>((resolve) => {
    const observer = new ResizeObserver(() => {
      if (visual.getBoundingClientRect().height > 200) {
        observer.disconnect()
        resolve()
      }
    })
    observer.observe(visual)
  })
}

export const before = defineFixture({
  width: 680,
  interact: loaded,
  render: () => (
    <NativeChatVisualFrame
      document={document}
      title="Sample session review"
      themeScope={themeScope}
      onRetired={retire}
    />
  )
})

export const review = defineFixture({
  width: 680,
  interact: loaded,
  render: () => (
    <NativeChatInteractiveVisual
      owner={owner}
      file="inline-review.html"
      document={document}
      title="Sample session review"
      themeScope={themeScope}
      onRetired={retire}
    />
  )
})
