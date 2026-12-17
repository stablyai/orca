// @vitest-environment happy-dom

import { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { NativeChatStructuredPromptCard } from './NativeChatStructuredPromptCard'

const approval: StructuredPromptItem = {
  itemId: 'approval-1',
  sequence: 2,
  revision: 1,
  observedAt: 1000,
  body: {
    kind: 'approval',
    title: 'Run shell command',
    description: 'git status',
    detail: 'git status',
    options: [
      { id: 'allow', label: 'Allow' },
      { id: 'deny', label: 'Deny' }
    ],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}

describe('NativeChatStructuredPromptCard during current-requests retention', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('keeps the card visible while disabling Approve, Deny, and Cancel until authority settles', () => {
    const respond = vi.fn(async () => null)
    const onCancel = vi.fn()
    const promptResponse = { respond, holds: () => false }
    const renderCard = (awaitingAuthority: boolean) =>
      act(() =>
        root.render(
          <NativeChatStructuredPromptCard
            prompt={approval}
            promptResponse={promptResponse}
            awaitingAuthority={awaitingAuthority}
            onCancel={onCancel}
            shouldFocus={false}
            answerInputRef={createRef<HTMLTextAreaElement>()}
          />
        )
      )

    renderCard(true)
    const buttons = [...container.querySelectorAll('button')]
    const allow = buttons.find((b) => b.textContent?.includes('Allow'))!
    const deny = buttons.find((b) => b.textContent?.includes('Deny'))!
    const cancel = container.querySelector<HTMLButtonElement>('button[aria-label="Cancel"]')!
    expect(container.textContent).toContain('Run shell command')
    expect(allow.disabled).toBe(true)
    expect(deny.disabled).toBe(true)

    act(() => {
      allow.click()
      deny.click()
      cancel.click()
      container
        .querySelector('[role="group"]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(respond).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()

    renderCard(false)
    expect(allow.disabled).toBe(false)
    act(() => {
      allow.click()
      cancel.click()
    })
    expect(respond).toHaveBeenCalledWith(approval, { kind: 'option', optionId: 'allow' })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})
