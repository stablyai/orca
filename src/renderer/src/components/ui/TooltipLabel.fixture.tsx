import { useState } from 'react'
import { FileText } from 'lucide-react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { NativeChatPromptPill } from '../native-chat/composer/editor/NativeChatPromptPill'
import { AccountSwitchRowItem } from '../status-bar/accounts/AccountSwitchRowItem'
import { claudeAccountCardSignIn } from '../status-bar/accounts/claude-account-card-sign-in'
import { UsageDisplayToggle } from '../status-bar/usage/usage-meter'
import { Button } from './button'
import { Input } from './input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from './dropdown-menu'
import { TooltipLabel } from './tooltip'

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

async function hover(target: Element | null): Promise<void> {
  if (!target) {
    throw new Error('Missing tooltip fixture target')
  }
  target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
  target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
  await wait(750)
}

export const promptPill = defineFixture({
  width: 520,
  render: () => (
    <div className="flex h-40 items-center bg-background p-8">
      <NativeChatPromptPill
        icon={FileText}
        label="release-notes.md"
        title="docs/releases/2026/release-notes.md"
        selected={false}
      />
    </div>
  ),
  interact: (frame) => hover(frame.querySelector('[data-variant="promptPill"]'))
})

export const nestedLabel = defineFixture({
  width: 520,
  render: () => (
    <div className="flex h-40 items-center bg-background p-8">
      <TooltipLabel label="Host: build-box">
        <div className="flex items-center gap-3 rounded border border-border p-3">
          <span className="text-xs text-muted-foreground">build-box</span>
          <TooltipLabel label="Open release-notes.md">
            <Button data-fixture-nested="" variant="outline" size="sm">
              release-notes.md
            </Button>
          </TooltipLabel>
        </div>
      </TooltipLabel>
    </div>
  ),
  interact: (frame) => hover(frame.querySelector('[data-fixture-nested]'))
})

function visibleTooltips(): string[] {
  return Array.from(document.querySelectorAll('[data-slot="tooltip-content"]'), (el) =>
    (el.textContent ?? '').trim()
  )
}

export const nestedFastMove = defineFixture({
  width: 520,
  render: () => (
    <div className="flex h-40 items-center bg-background p-8">
      <TooltipLabel label="Host: build-box">
        <div className="flex items-center gap-3 rounded border border-border p-3">
          <span data-fixture-outer="" className="text-xs text-muted-foreground">
            build-box
          </span>
          <TooltipLabel label="Open release-notes.md">
            <Button data-fixture-nested="" variant="outline" size="sm">
              release-notes.md
            </Button>
          </TooltipLabel>
        </div>
      </TooltipLabel>
    </div>
  ),
  interact: async (frame) => {
    const outer = frame.querySelector('[data-fixture-outer]')
    outer?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await wait(300)
    await hover(frame.querySelector('[data-fixture-nested]'))
    const shown = visibleTooltips()
    if (shown.some((text) => text.startsWith('Host'))) {
      throw new Error(`Ancestor label opened over a nested label: ${shown.join(' | ')}`)
    }
  }
})

export const longLabel = defineFixture({
  width: 520,
  render: () => (
    <div className="flex h-56 items-center bg-background p-8">
      <TooltipLabel
        label={`Queued: ${'Rebuild the release candidate after the sidebar fixes land, then rerun every golden journey on Windows and Linux before tagging. '.repeat(3)}`}
      >
        <Button data-fixture-long="" variant="outline" size="sm">
          Queued message
        </Button>
      </TooltipLabel>
    </div>
  ),
  interact: async (frame) => {
    await hover(frame.querySelector('[data-fixture-long]'))
    const content = document.querySelector('[data-slot="tooltip-content"]')
    const right = content?.getBoundingClientRect().right ?? Infinity
    if (right > window.innerWidth) {
      throw new Error(`Long tooltip overflowed the window: right=${right}`)
    }
  }
})

function UsageMenu(): React.JSX.Element {
  return (
    <div className="h-64 bg-background p-8">
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <TooltipLabel label="Usage options">
            <Button data-fixture-menu="" variant="outline" size="sm">
              Usage
            </Button>
          </TooltipLabel>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={4}>
          <AccountSwitchRowItem
            data-fixture-account=""
            label="developer@example.com"
            detail="build-box · workspace account"
            active
          >
            <TooltipLabel label="Session usage: 41% used">
              <span data-fixture-account-usage="" className="tabular-nums">
                41%
              </span>
            </TooltipLabel>
          </AccountSwitchRowItem>
          <UsageDisplayToggle asMenuItem />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

async function openMenu(frame: HTMLElement): Promise<void> {
  frame
    .querySelector('[data-fixture-menu]')
    ?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
  await wait(50)
}

export const menuAction = defineFixture({
  width: 560,
  store: { usagePercentageDisplay: 'used' },
  render: () => <UsageMenu />,
  interact: async (frame) => {
    await openMenu(frame)
    const toggle = document.querySelector<HTMLButtonElement>('[data-usage-display-toggle]')
    if (!toggle) {
      throw new Error('Usage menu did not open through the tooltip trigger')
    }
    toggle.click()
    await wait(50)
  }
})

export const accountRow = defineFixture({
  width: 560,
  render: () => <UsageMenu />,
  interact: async (frame) => {
    await openMenu(frame)
    await hover(document.querySelector('[data-fixture-account]'))
  }
})

export const nestedAccountUsage = defineFixture({
  width: 560,
  render: () => <UsageMenu />,
  interact: async (frame) => {
    await openMenu(frame)
    await hover(document.querySelector('[data-fixture-account-usage]'))
    if (!document.querySelector('[data-fixture-account]')?.hasAttribute('data-highlighted')) {
      throw new Error('Account row lost menu highlight under its nested usage label')
    }
  }
})

function OptionalLabel(): React.JSX.Element {
  const [labeled, setLabeled] = useState(false)
  return (
    <div className="flex h-40 items-center gap-3 bg-background p-8">
      <TooltipLabel label={labeled ? 'Draft title' : undefined}>
        <Input data-fixture-draft="" aria-label="Draft title" defaultValue="Original draft" />
      </TooltipLabel>
      <Button data-fixture-label="" variant="outline" onClick={() => setLabeled(true)}>
        Add label
      </Button>
    </div>
  )
}

export const optionalLabel = defineFixture({
  width: 560,
  render: () => <OptionalLabel />,
  interact: async (frame) => {
    const input = frame.querySelector<HTMLInputElement>('[data-fixture-draft]')
    if (!input) {
      throw new Error('Missing draft input')
    }
    input.value = 'Unsaved draft'
    frame.querySelector<HTMLButtonElement>('[data-fixture-label]')?.click()
    await wait(50)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    input.focus()
  }
})

function SignInMenu(): React.JSX.Element {
  const [signingInId, setSigningInId] = useState<string | null>(null)
  return (
    <div className="h-64 bg-background p-8">
      <DropdownMenu defaultOpen modal={false}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm">
            Claude account
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" sideOffset={4}>
          {claudeAccountCardSignIn({
            claude: null,
            target: { id: 'developer', label: 'developer@example.com', needsSignIn: true },
            signingInId,
            disabled: false,
            onSignIn: setSigningInId
          })}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export const signedOutAccount = defineFixture({
  width: 560,
  render: () => <SignInMenu />,
  interact: () => hover(document.querySelector('[role="status"]'))
})

export const signInAction = defineFixture({
  width: 560,
  render: () => <SignInMenu />,
  interact: async () => {
    const button = document.querySelector<HTMLButtonElement>('button[aria-label^="Sign in"]')
    if (!button) {
      throw new Error('Missing account sign-in action')
    }
    button.click()
    await wait(50)
  }
})
