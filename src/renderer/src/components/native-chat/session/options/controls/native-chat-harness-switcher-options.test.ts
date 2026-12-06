import { expect, it } from 'vitest'
import { harnessDraftEditCommit } from './native-chat-harness-switcher-options'

it('keeps the picker open while another agent’s effort is stepped', () => {
  expect(harnessDraftEditCommit('choice')).toEqual({ close: false })
  expect(harnessDraftEditCommit('speed')).toEqual({ close: false })
})
