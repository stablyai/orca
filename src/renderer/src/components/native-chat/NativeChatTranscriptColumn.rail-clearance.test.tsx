// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { NativeChatTranscriptColumn } from './NativeChatTranscriptColumn'

afterEach(cleanup)

it('marks a group chat column for rail clearance on the rendered element', () => {
  const { container } = render(
    <NativeChatTranscriptColumn botGroupRailClearance>rows</NativeChatTranscriptColumn>
  )
  const column = container.querySelector('[data-native-chat-transcript-column]')
  expect(column?.hasAttribute('data-bot-group-rail-clearance')).toBe(true)
})

it('leaves other transcript columns without the group rail clearance', () => {
  const { container } = render(<NativeChatTranscriptColumn>rows</NativeChatTranscriptColumn>)
  const column = container.querySelector('[data-native-chat-transcript-column]')
  expect(column?.hasAttribute('data-bot-group-rail-clearance')).toBe(false)
})
