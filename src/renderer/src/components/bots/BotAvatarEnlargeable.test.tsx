// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { BotAvatar } from './BotAvatar'

afterEach(cleanup)

it('returns focus to the fold toggle when the avatar trigger is hidden in a closed fold', async () => {
  const { container, getByRole } = render(
    <div data-native-chat-bot-fold="">
      <button type="button" data-native-chat-bot-fold-toggle="">
        toggle
      </button>
      <span hidden>
        <BotAvatar
          bot={{
            id: 'ada',
            name: 'Ada',
            avatar: '🦊',
            avatarColor: null,
            avatarOutfit: null,
            hostId: 'local'
          }}
          enlargeKey="slot1"
        />
      </span>
    </div>
  )
  fireEvent.click(container.querySelector('button[aria-label*="Ada"]')!)
  expect(getByRole('dialog')).toBeTruthy()
  fireEvent.click(getByRole('button', { name: /close/i }))
  await waitFor(() =>
    expect(document.activeElement).toBe(
      container.querySelector('[data-native-chat-bot-fold-toggle]')
    )
  )
})
