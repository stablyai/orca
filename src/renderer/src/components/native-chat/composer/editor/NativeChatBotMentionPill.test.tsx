// @vitest-environment happy-dom
import { createRef } from 'react'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { botMentionToken } from '#shared/bots/turns/bot-mention-context'
import {
  NativeChatBotMentionTargetContext,
  type NativeChatBotMentionTarget
} from '../../native-chat-room-context'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { NativeChatPromptEditor } from './NativeChatPromptEditor'

afterEach(() => {
  cleanup()
})

function renderDraft(
  value: string,
  lookup: (
    id: string,
    server?: string,
    client?: string
  ) => NativeChatBotMentionTarget | null | undefined
) {
  const inputRef = createRef<NativeChatComposerInput>()
  return render(
    <NativeChatBotMentionTargetContext.Provider value={lookup}>
      <NativeChatPromptEditor
        inputRef={inputRef}
        initialValue={value}
        disabled={false}
        placeholder="Ask anything, @ or /"
        onChange={() => {}}
        onSelect={() => {}}
      />
    </NativeChatBotMentionTargetContext.Provider>
  )
}

describe('NativeChatBotMentionPill host collision display', () => {
  it('shows host with Server icon only on colliding remote chips and keeps local/unique chips name-only', async () => {
    const targets = new Map<string, NativeChatBotMentionTarget>([
      ['eng-local', { name: 'Eng Bot', avatar: <span>E</span>, paused: false }],
      [
        'eng-work@work-mac',
        { name: 'Eng Bot', avatar: <span>E</span>, paused: false, hostLabel: 'Work Mac' }
      ],
      [
        'eng-build@build-box',
        { name: 'Eng Bot', avatar: <span>E</span>, paused: true, hostLabel: 'Build Box' }
      ],
      ['mob-work@work-mac', { name: 'Mobile bot', avatar: <span>M</span>, paused: false }]
    ])
    const draft = [
      botMentionToken({ id: 'eng-local', name: 'Eng Bot' }),
      botMentionToken({ id: 'eng-work', name: 'Eng Bot' }, undefined, 'work-mac'),
      botMentionToken({ id: 'eng-build', name: 'Eng Bot' }, undefined, 'build-box'),
      botMentionToken({ id: 'mob-work', name: 'Mobile bot' }, undefined, 'work-mac')
    ].join(' ')

    const { container } = renderDraft(draft, (id, server) =>
      targets.get(server ? `${id}@${server}` : id)
    )

    await waitFor(() =>
      expect(container.querySelectorAll('[data-native-chat-bot-mention]')).toHaveLength(4)
    )

    const pillOf = (id: string) =>
      container.querySelector<HTMLElement>(
        `[data-native-chat-bot-mention="${id}"] [data-slot="badge"]`
      )!

    // Local chip in a colliding pair stays name-only.
    const localPill = pillOf('eng-local')
    expect(localPill.querySelector('[data-slot="prompt-pill-host"]')).toBeNull()
    expect(localPill.getAttribute('title')).toBe('Eng Bot')
    expect(localPill.querySelector('.sr-only')?.textContent).toBe('Mentioned bot: Eng Bot')

    // Non-colliding remote chip stays name-only.
    const uniqueRemotePill = pillOf('mob-work')
    expect(uniqueRemotePill.querySelector('[data-slot="prompt-pill-host"]')).toBeNull()
    expect(uniqueRemotePill.getAttribute('title')).toBe('Mobile bot')
    expect(uniqueRemotePill.querySelector('.sr-only')?.textContent).toBe(
      'Mentioned bot: Mobile bot'
    )

    // Colliding remote chip shows 12px Server icon + host label and announces "Eng Bot on Work Mac".
    const collidingRemotePill = pillOf('eng-work')
    const hostEl = collidingRemotePill.querySelector('[data-slot="prompt-pill-host"]')
    expect(hostEl).not.toBeNull()
    expect(hostEl?.querySelector('svg')).not.toBeNull()
    expect(hostEl?.textContent).toBe('Work Mac')
    expect(collidingRemotePill.getAttribute('title')).toBe('Eng Bot on Work Mac')
    expect(collidingRemotePill.querySelector('.sr-only')?.textContent).toBe(
      'Mentioned bot: Eng Bot on Work Mac'
    )

    // Paused colliding remote chip preserves paused title and spoken suffix.
    const pausedPill = pillOf('eng-build')
    expect(pausedPill.querySelector('[data-slot="prompt-pill-host"]')?.textContent).toBe(
      'Build Box'
    )
    expect(pausedPill.getAttribute('title')).toBe('Eng Bot on Build Box: Paused')
    expect(pausedPill.querySelector('.sr-only')?.textContent).toBe(
      'Mentioned bot: Eng Bot on Build Box, paused'
    )
  })
})
