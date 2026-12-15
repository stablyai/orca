// @vitest-environment happy-dom
import { useMemo, useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ExternalConversationLink } from '../../../../../shared/connectors/external-conversation-link'
import {
  NativeChatSlackMirrorContext,
  type NativeChatSlackMirror
} from './native-chat-slack-mirror'
import { NativeChatSlackMirrorItem } from './NativeChatSlackMirrorItem'

afterEach(() => {
  cleanup()
})

function makeLink(fields: Partial<ExternalConversationLink> = {}): ExternalConversationLink {
  return {
    source: 'slack',
    externalId: 'T1:C9:1700000000.000100:U5',
    sessionId: 's1',
    agent: 'claude',
    paneKey: 'chat:s1',
    bot: { kind: 'bot', botId: 'atlas' },
    place: '#eng',
    opener: { role: 'member', name: 'Sam Lee' },
    mirror: true,
    createdAt: 1,
    ...fields
  }
}

function SlackMirrorHarness({
  linkFields,
  onSetOn
}: {
  linkFields?: Partial<ExternalConversationLink>
  onSetOn: (on: boolean) => void
}) {
  const [mirrorOn, setMirrorOn] = useState(linkFields?.mirror ?? true)
  const value = useMemo<NativeChatSlackMirror>(
    () => ({
      bot: () => null,
      botName: 'Atlas',
      sessionId: 's1',
      link: makeLink({ ...linkFields, mirror: mirrorOn }),
      anyPosted: false,
      setOn: async (on) => {
        setMirrorOn(on)
        onSetOn(on)
        return true
      },
      post: async () => true,
      status: async () => null
    }),
    [linkFields, mirrorOn, onSetOn]
  )
  return (
    <TooltipProvider>
      <NativeChatSlackMirrorContext.Provider value={value}>
        <NativeChatSlackMirrorItem />
      </NativeChatSlackMirrorContext.Provider>
    </TooltipProvider>
  )
}

it('reaches Post this chat to Slack with keyboard arrows and toggles it without closing the menu', async () => {
  const onSetOn = vi.fn()
  render(<SlackMirrorHarness onSetOn={onSetOn} />)

  const trigger = screen.getByRole('button', { name: /Also posts to #eng thread/ })
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })

  const item = await screen.findByRole('menuitemcheckbox', { name: 'Post this chat to Slack' })
  expect(item.getAttribute('aria-checked')).toBe('true')
  expect(document.activeElement).toBe(item)

  fireEvent.keyDown(item, { key: ' ' })
  fireEvent.keyUp(item, { key: ' ' })
  expect(onSetOn).toHaveBeenLastCalledWith(false)
  expect(item.getAttribute('aria-checked')).toBe('false')
  expect(screen.queryByRole('menu')).not.toBeNull()

  fireEvent.keyDown(item, { key: 'Enter' })
  expect(onSetOn).toHaveBeenLastCalledWith(true)
  expect(item.getAttribute('aria-checked')).toBe('true')
  expect(screen.queryByRole('menu')).not.toBeNull()

  fireEvent.keyDown(item, { key: 'ArrowDown' })
  const openInSlack = screen.getByRole('menuitem', { name: 'Open in Slack' })
  await waitFor(() => expect(document.activeElement).toBe(openInSlack))

  fireEvent.keyDown(openInSlack, { key: 'ArrowUp' })
  await waitFor(() => expect(document.activeElement).toBe(item))

  fireEvent.click(item)
  expect(onSetOn).toHaveBeenLastCalledWith(false)
  expect(item.getAttribute('aria-checked')).toBe('false')
  expect(screen.queryByRole('menu')).not.toBeNull()
})

it('disables the menuitemcheckbox when mirroring is blocked while keeping its detail text outside the disabled item', async () => {
  const onSetOn = vi.fn()
  render(
    <SlackMirrorHarness
      linkFields={{ mirror: false, mirrorBlocked: 'thread_unavailable' }}
      onSetOn={onSetOn}
    />
  )

  const trigger = screen.getByRole('button', { name: /Only in Orca/ })
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })

  const item = await screen.findByRole('menuitemcheckbox', { name: 'Post this chat to Slack' })
  expect(item.getAttribute('aria-disabled')).toBe('true')
  expect(item.getAttribute('aria-checked')).toBe('false')
  expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Open in Slack' }))

  fireEvent.click(item)
  expect(onSetOn).not.toHaveBeenCalled()

  const describedBy = item.getAttribute('aria-describedby')
  expect(describedBy).toBeTruthy()
  const detail = describedBy ? document.getElementById(describedBy) : null
  expect(detail?.textContent).toBe('This Slack thread was deleted or its channel archived.')
  expect(item.contains(detail)).toBe(false)
})
