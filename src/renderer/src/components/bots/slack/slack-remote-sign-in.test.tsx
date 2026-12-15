// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { SlackApproveStep } from './SlackApproveStep'
import { SlackReconnectStep } from './SlackReconnectStep'
import { SlackHandOffOfferStep } from './slack-hand-off-parts'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/fixture'), machineName: 'MacBook Pro' }
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const buttons = () => [...container.querySelectorAll('button')].map((b) => b.textContent?.trim())
const click = (label: string) =>
  act(() =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!.click()
  )
const visibleText = () => {
  const clone = container.cloneNode(true)
  if (!(clone instanceof HTMLElement)) {
    return ''
  }
  clone.querySelectorAll('[hidden]').forEach((node) => node.remove())
  return clone.textContent ?? ''
}

describe('1a: Slack sign-in expired on the bot’s computer', () => {
  function show() {
    const onUse = vi.fn()
    act(() =>
      root.render(
        <TooltipProvider>
          <SlackReconnectStep
            hostName="m4-air"
            offer={{ email: 'alex@example.com', teamId: 'T1' }}
            mine={false}
            ownEmail="alex@example.com"
            error={null}
            onUse={onUse}
            onSubmit={() => {}}
            onCancel={() => {}}
          />
        </TooltipProvider>
      )
    )
    return { onUse }
  }

  it('asks one question with two buttons, naming this computer and no account', () => {
    const { onUse } = show()
    expect(visibleText()).toContain('Use your MacBook Pro’s Slack sign-in instead?')
    expect(visibleText()).not.toContain('alex@example.com')
    expect(buttons().filter((label) => label !== '')).toEqual(
      expect.arrayContaining(['Sign in again', 'Use MacBook Pro’s sign-in'])
    )
    click('Use MacBook Pro’s sign-in')
    expect(onUse).toHaveBeenCalledWith('T1')
  })

  it('Sign in again shows the token form, and Cancel goes back to the question', () => {
    show()
    expect(container.querySelector('input')?.closest('[hidden]')).not.toBeNull()
    click('Sign in again')
    expect(container.querySelector('input')?.closest('[hidden]')).toBeNull()
    expect(visibleText()).not.toContain('Use your MacBook Pro’s Slack sign-in instead?')
    click('Cancel')
    expect(visibleText()).toContain('Use your MacBook Pro’s Slack sign-in instead?')
  })

  it('opens Slack app settings in this computer’s browser, never a browser for the bot’s computer', async () => {
    const opened: string[] = []
    vi.stubGlobal('api', {
      shell: { openUrl: async (url: string) => void opened.push(url) },
      ui: { readClipboardText: async () => '' }
    })
    try {
      show()
      click('Sign in again')
      await act(async () => click('Open Slack app settings'))
      expect(opened).toEqual(['https://api.slack.com/apps'])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('1b: first Slack setup with this computer’s sign-in', () => {
  it('leads with this computer’s sign-in, the token form behind Set up another way', () => {
    const onUse = vi.fn()
    const onAnotherWay = vi.fn()
    act(() =>
      root.render(<SlackHandOffOfferStep teamId="T1" onUse={onUse} onAnotherWay={onAnotherWay} />)
    )
    expect(container.textContent).toContain(
      'Your MacBook Pro is already signed in to Slack. Use that sign-in?'
    )
    expect(buttons()).toEqual(['Set up another way', 'Use MacBook Pro’s sign-in'])
    click('Set up another way')
    expect(onAnotherWay).toHaveBeenCalled()
    click('Use MacBook Pro’s sign-in')
    expect(onUse).toHaveBeenCalledWith('T1')
  })
})

describe('2a/2b: the Slack approval link', () => {
  const link = {
    authorizeUrl: 'https://slack.com/oauth/v2/authorize?client_id=1&state=s',
    expiresAt: new Date(2026, 10, 22, 16, 42).getTime()
  }

  function show(copied: boolean) {
    const onCopy = vi.fn(async () => {})
    act(() =>
      root.render(
        <SlackApproveStep
          hostName="m4-air"
          link={link}
          copied={copied}
          onCopy={onCopy}
          onNewLink={() => {}}
        />
      )
    )
    return { onCopy }
  }

  it('a link copied by hand from the field counts as Copy link', () => {
    const view = show(true)
    expect(container.querySelector('input')?.value).toBe(link.authorizeUrl)
    act(() => {
      container.querySelector('input')!.dispatchEvent(new Event('copy', { bubbles: true }))
    })
    expect(view.onCopy).toHaveBeenCalledWith(true)
  })
})
