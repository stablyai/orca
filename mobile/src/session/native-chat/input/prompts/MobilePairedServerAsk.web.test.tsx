// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PairedServerAskList } from '../../../../../../src/shared/rpc-contract/paired-server-asks-params'
import { translate } from '../../../../i18n/mobile-i18n'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('../../../../components/nav-bar/PullDownMenu', () => ({ PullDownMenu: () => null }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('lucide-react-native', () => {
  const Icon = () => null
  return {
    AlertTriangle: Icon,
    Check: Icon,
    ChevronDown: Icon,
    ChevronUp: Icon,
    Ellipsis: Icon,
    Square: Icon
  }
})
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => translate
}))
vi.mock('../../transcript/message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: () => null
}))
vi.mock('../../../../platform/haptics/haptics', () => ({
  triggerSelection: () => {},
  triggerMediumImpact: () => {}
}))

import { pairedServerAskSlot } from './MobilePairedServerAsk'
import { MobileNativeChatPermission } from './MobileNativeChatPermission'
import { MobileNativeChatPromptStrip } from './MobileNativeChatPromptStrip'
import { useMobileNativeChatWorkerApprovalSlot } from './MobileNativeChatWorkerApproval'
import type { MobilePairedServerDecision } from './use-mobile-paired-server-asks'

const baseCard = {
  messageId: 'msg-1',
  environmentId: 'env-cedar',
  serverName: 'CedarBox',
  botId: 'agent-loom',
  botName: 'Loom',
  botChatSessionId: 'chat-loom',
  rootSession: '',
  from: { label: 'CedarBox', sender: null },
  subject: '',
  body: '',
  createdAt: '2026-12-11T00:00:00.000Z'
}

const serverAccessCard = PairedServerAskList.parse({
  cards: [{ ...baseCard, kind: 'server_access' }]
}).cards[0]

const legacyCard = PairedServerAskList.parse({
  cards: [{ ...baseCard, subject: 'Check build', body: 'Status?' }]
}).cards[0]

function PairedAskHarness({
  card = serverAccessCard,
  notice,
  onDecision
}: {
  card?: typeof serverAccessCard
  notice?: string | null
  onDecision: (decision: MobilePairedServerDecision) => Promise<boolean>
}) {
  const [folded, setFolded] = useState<string | null>(null)
  const slot = pairedServerAskSlot(
    {
      open: [card],
      answer: async (_card, decision) => onDecision(decision)
    },
    card,
    folded,
    setFolded,
    translate,
    notice
  )
  return (
    <>
      <MobileNativeChatPromptStrip prompt={slot.strip} />
      {slot.card}
    </>
  )
}

function pressWithTap(el: HTMLElement): void {
  act(() => {
    el.click()
  })
}

function WorkerSlotPairedAskHarness({
  deferWhileTyping,
  onDecision
}: {
  deferWhileTyping: boolean
  onDecision: (decision: MobilePairedServerDecision) => Promise<boolean>
}) {
  const slot = useMobileNativeChatWorkerApprovalSlot(
    {
      open: [],
      receipts: [],
      answer: async () => false,
      pairedServerAsks: {
        open: [serverAccessCard],
        answer: async (_card, decision) => onDecision(decision)
      }
    },
    false,
    null,
    deferWhileTyping
  )
  return (
    <>
      <MobileNativeChatPromptStrip prompt={slot.strip} />
      {slot.card}
    </>
  )
}

describe('MobilePairedServerAsk phone card', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const buttons = (): HTMLElement[] => [
    ...container.querySelectorAll<HTMLElement>('[role="button"]')
  ]
  const buttonLabels = (): string[] =>
    buttons().map((el) => el.getAttribute('aria-label') ?? el.textContent?.trim() ?? '')

  it('shows three actions with a single Not now that declines and omits the redundant collapse footer', async () => {
    const decisions: MobilePairedServerDecision[] = []
    act(() => {
      root.render(
        <PairedAskHarness
          onDecision={async (decision) => {
            decisions.push(decision)
            return true
          }}
        />
      )
    })

    expect(buttonLabels()).toEqual(['Collapse', 'Allow once', 'Always allow', 'Not now'])
    expect(buttons().filter((el) => el.getAttribute('aria-label') === 'Not now')).toHaveLength(1)

    const notNow = buttons().find((el) => el.getAttribute('aria-label') === 'Not now')!
    pressWithTap(notNow)
    await vi.waitFor(() => expect(decisions).toEqual(['not_now']))
  })

  it('keeps the notice without re-adding the redundant collapse footer link', () => {
    act(() => {
      root.render(
        <PairedAskHarness notice="Could not reach host." onDecision={async () => false} />
      )
    })

    expect(buttonLabels()).toEqual(['Collapse', 'Allow once', 'Always allow', 'Not now'])
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('Could not reach host.')
  })

  it('collapses via the accessible chevron without deciding and reopens from tap and keyboard-deferred strip', () => {
    const decisions: MobilePairedServerDecision[] = []
    act(() => {
      root.render(
        <PairedAskHarness
          onDecision={async (decision) => {
            decisions.push(decision)
            return true
          }}
        />
      )
    })

    const chevron = container.querySelector<HTMLElement>('[data-testid="prompt-card-fold"]')!
    expect(chevron.tagName).toBe('BUTTON')
    expect(chevron.getAttribute('type')).toBe('button')
    expect(chevron.getAttribute('role')).toBe('button')
    expect(chevron.getAttribute('tabindex')).toBe('0')
    expect(chevron.getAttribute('aria-label')).toBe('Collapse')
    expect(chevron.getAttribute('aria-expanded')).toBe('true')

    // Collapse chevron hides card, shows strip, and never sends a decision.
    pressWithTap(chevron)
    expect(container.querySelector('[data-testid="native-chat-approval-card"]')).toBeNull()
    expect(decisions).toEqual([])

    const expandButton = container.querySelector<HTMLElement>(
      '[data-testid="native-chat-prompt-strip"] [role="button"]'
    )!
    expect(expandButton.tagName).toBe('BUTTON')
    expect(expandButton.getAttribute('type')).toBe('button')
    expect(expandButton.getAttribute('tabindex')).toBe('0')
    expect(expandButton.getAttribute('aria-label')).toBe(
      'Expand: Let agents on CedarBox message bots here?'
    )
    expect(expandButton.getAttribute('aria-expanded')).toBe('false')

    // Reopen from strip (native focusable button handles both tap and Enter/Space keyboard activation).
    act(() => {
      expandButton.focus()
    })
    expect(document.activeElement).toBe(expandButton)
    pressWithTap(expandButton)
    expect(container.querySelector('[data-testid="native-chat-approval-card"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="native-chat-prompt-strip"]')).toBeNull()
    expect(decisions).toEqual([])

    // Deferred while typing on keyboard: opens as collapsed strip and reopens cleanly with three actions and one Not now.
    act(() => {
      root.render(
        <WorkerSlotPairedAskHarness
          deferWhileTyping
          onDecision={async (decision) => {
            decisions.push(decision)
            return true
          }}
        />
      )
    })
    expect(container.querySelector('[data-testid="native-chat-approval-card"]')).toBeNull()
    const deferredExpand = container.querySelector<HTMLElement>(
      '[data-testid="native-chat-prompt-strip"] [role="button"]'
    )!
    pressWithTap(deferredExpand)
    expect(container.querySelector('[data-testid="native-chat-approval-card"]')).not.toBeNull()
    expect(buttonLabels()).toEqual(['Collapse', 'Allow once', 'Always allow', 'Not now'])
    expect(decisions).toEqual([])
  })

  it('keeps the collapse footer unchanged on unrelated approval prompts and legacy paired-server prompts', () => {
    let collapsed = 0
    act(() => {
      root.render(
        <MobileNativeChatPermission
          permission={{
            title: 'Allow bash?',
            options: [
              { label: 'Allow', send: 'allow' },
              { label: 'Deny', send: 'deny', declines: true }
            ]
          }}
          onRespond={async () => true}
          onCollapse={() => {
            collapsed += 1
          }}
        />
      )
    })

    expect(buttonLabels()).toEqual(['Collapse', 'Allow', 'Deny', 'Not now'])
    pressWithTap(buttons().find((el) => el.getAttribute('aria-label') === 'Not now')!)
    expect(collapsed).toBe(1)

    // Legacy paired-server prompt (no kind: 'server_access', options end with Deny) keeps its Not now footer.
    act(() => {
      root.render(<PairedAskHarness card={legacyCard} onDecision={async () => true} />)
    })
    expect(buttonLabels()).toEqual([
      'Collapse',
      'Allow once',
      'Always allow CedarBox',
      'Deny',
      'Not now'
    ])
  })
})
