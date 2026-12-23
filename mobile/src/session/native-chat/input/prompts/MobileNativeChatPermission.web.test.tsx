// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { translate } from '../../../../i18n/mobile-i18n'
import { mobileNativeChatApprovalSay } from './mobile-native-chat-approval-say'
import {
  projectStructuredPermission,
  type StructuredApprovalItem
} from './mobile-structured-agent-prompts'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: vi.fn() } }))
vi.mock('lucide-react-native', () => {
  const Icon = () => null
  return { AlertTriangle: Icon, ArrowUp: Icon, Check: Icon, ChevronDown: Icon, Ellipsis: Icon }
})
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => translate
}))
vi.mock('../../transcript/message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: ({ content }: { content: string }) => content
}))
vi.mock('../../../../platform/haptics/haptics', () => ({
  triggerSelection: () => {},
  triggerMediumImpact: () => {}
}))
vi.mock('../../../../components/nav-bar/PullDownMenu', () => ({
  PullDownMenu: ({
    visible,
    groups
  }: {
    visible: boolean
    groups: readonly (readonly {
      id?: string
      label: string
      disabled?: boolean
      onPress: () => void
    }[])[]
  }) =>
    visible ? (
      <div role="menu">
        {groups.flat().map((item) => (
          <button
            key={item.id ?? item.label}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={item.onPress}
          >
            {item.label}
          </button>
        ))}
      </div>
    ) : null
}))

import { MobileNativeChatPermission } from './MobileNativeChatPermission'

const baseOptions = [
  { id: 'allow', label: 'Allow', intent: 'allow_once' as const },
  { id: 'allowForSession', label: 'Allow for this session', intent: 'allow_always' as const },
  { id: 'deny', label: 'Deny', intent: 'reject_once' as const }
]

function project(
  overrides: Partial<StructuredApprovalItem['body']> = {},
  agent = 'claude',
  promptCancel = true
) {
  const item: StructuredApprovalItem = {
    itemId: 'item-1',
    revision: 1,
    sequence: 1,
    observedAt: 0,
    body: {
      kind: 'approval',
      title: 'Allow Bash?',
      toolName: 'Bash',
      description: 'Run tests',
      detail: JSON.stringify({ command: 'pnpm test' }),
      options: baseOptions,
      declineFeedback: true,
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null },
      ...overrides
    }
  }
  return projectStructuredPermission(item, mobileNativeChatApprovalSay(translate), {
    agent,
    appendComposerText: true,
    hostSupport: { promptCancel }
  })!
}

const click = (el: HTMLElement): void => act(() => el.click())

describe('MobileNativeChatPermission', () => {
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

  const q = (sel: string) => container.querySelector<HTMLElement>(sel)!
  const texts = (sel: string) =>
    [...container.querySelectorAll<HTMLElement>(sel)].map((el) => el.textContent?.trim())

  it('renders Deny/Allow side by side and omits Stop in ⋯ when Claude cancel only dismisses', async () => {
    const sent: string[] = []
    const onCancel = vi.fn(async () => true)
    act(() =>
      root.render(
        <MobileNativeChatPermission
          permission={project()}
          onRespond={async (s) => (sent.push(s), true)}
          onCancel={onCancel}
        />
      )
    )
    expect(container.textContent).toContain('Run this command?')
    expect(texts('[data-testid="native-chat-approval-actions"] [role="button"]')).toEqual([
      'Deny',
      'Allow'
    ])
    // A short command without a Show all toggle must never be line-clamped.
    expect(container.querySelector('[data-testid="approval-command-toggle"]')).toBeNull()
    expect(
      getComputedStyle(q('[data-testid="native-chat-approval-command"] [dir="auto"]')).textOverflow
    ).toBe('')
    const more = q('[data-testid="approval-card-more"]')
    expect(more.getAttribute('aria-expanded')).toBe('false')
    click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(texts('[role="menuitem"]')).toEqual(['Allow for session'])
    click(q('[role="menuitem"]'))
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toContain('allowForSession')
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('wires Codex 4-option ⋯ Deny and stop to the host cancel option without duplicating onCancel', async () => {
    const sent: string[] = []
    const onCancel = vi.fn(async () => true)
    const perm = project(
      {
        title: 'Run a command?',
        toolName: undefined,
        detail: 'git status',
        options: [
          { id: 'accept', label: 'Allow', intent: 'allow_once' },
          { id: 'acceptForSession', label: 'Allow for this session', intent: 'allow_always' },
          { id: 'decline', label: 'Deny', intent: 'reject_once' },
          { id: 'cancel', label: 'Stop' }
        ]
      },
      'codex'
    )
    act(() =>
      root.render(
        <MobileNativeChatPermission
          permission={perm}
          onRespond={async (s) => (sent.push(s), true)}
          onCancel={onCancel}
        />
      )
    )
    click(q('[data-testid="approval-card-more"]'))
    expect(texts('[role="menuitem"]')).toEqual(['Allow for session', 'Deny and stop'])
    click(container.querySelectorAll<HTMLElement>('[role="menuitem"]')[1]!)
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toContain('%22cancel%22')
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('offers Dismiss in ⋯ for Claude plans, avoids Answer in terminal for lone cancel, and keeps blockedPath visible when reason is clamped', async () => {
    const openWorker = vi.fn()
    const planCancel = vi.fn(async () => true)
    const plan = project({
      title: 'Review proposed plan',
      toolName: undefined,
      subject: { kind: 'plan', text: '# Plan' },
      options: [
        { id: 'allow', label: 'Approve plan', intent: 'allow_once' },
        { id: 'deny', label: 'Keep planning', intent: 'reject_once' }
      ]
    })
    act(() =>
      root.render(
        <MobileNativeChatPermission
          permission={plan}
          onRespond={async () => true}
          onCancel={planCancel}
        />
      )
    )
    expect(texts('[data-testid="native-chat-approval-actions"] [role="button"]')).toEqual([
      'Approve plan',
      'Keep planning'
    ])
    click(q('[data-testid="approval-card-more"]'))
    expect(texts('[role="menuitem"]')).toEqual(['Dismiss'])
    click(q('[role="menuitem"]'))
    await vi.waitFor(() => expect(planCancel).toHaveBeenCalledTimes(1))

    // Without onCancel, a plan card's menu is empty and ⋯ is omitted.
    act(() =>
      root.render(
        <MobileNativeChatPermission
          key="plan-no-cancel"
          permission={plan}
          onRespond={async () => true}
        />
      )
    )
    expect(container.querySelector('[data-testid="approval-card-more"]')).toBeNull()

    // A lone Codex cancel moved into ⋯ must not trigger "Answer in terminal".
    const loneCancel = project({ options: [{ id: 'cancel', label: 'Stop' }] }, 'codex')
    act(() =>
      root.render(
        <MobileNativeChatPermission
          key="lone-cancel"
          permission={loneCancel}
          onRespond={async () => true}
          onAnswerInTerminal={() => {}}
        />
      )
    )
    expect(texts('[data-testid="native-chat-approval-actions"] [role="button"]')).toEqual([])

    const longPerm = project({
      detail: JSON.stringify({ command: 'a\nb\nc\nd\ne', dangerouslyDisableSandbox: true }),
      decisionReason:
        'Dangerous rm operation on possibly-empty variable path that wraps past two lines before mentioning /etc/hosts in the clamped tail.',
      blockedPath: '/etc/hosts'
    })
    act(() =>
      root.render(
        <MobileNativeChatPermission
          key="long"
          permission={longPerm}
          onRespond={async () => true}
          onOpenWorker={openWorker}
        />
      )
    )
    expect(
      q('[data-testid="native-chat-approval-needs-access"]').compareDocumentPosition(
        q('[data-testid="native-chat-approval-reason"]')
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(container.textContent).toContain('dangerouslyDisableSandbox')
    const cmdEl = q('[data-testid="native-chat-approval-command"] [dir="auto"]')
    const cmdToggle = q('[data-testid="approval-command-toggle"]')
    expect(getComputedStyle(cmdEl).textOverflow).toBe('ellipsis')
    click(cmdToggle)
    expect(cmdToggle.getAttribute('aria-expanded')).toBe('true')
    expect(getComputedStyle(cmdEl).textOverflow).toBe('')
    const reasonEl = q('[data-testid="native-chat-approval-reason"] [dir="auto"]')
    const reasonToggle = q('[data-testid="approval-reason-toggle"]')
    expect(getComputedStyle(reasonEl).textOverflow).toBe('ellipsis')
    click(reasonToggle)
    expect(reasonToggle.getAttribute('aria-expanded')).toBe('true')
    expect(getComputedStyle(reasonEl).textOverflow).toBe('')
    click(
      [...container.querySelectorAll<HTMLElement>('[role="button"]')].find(
        (el) => el.textContent?.trim() === 'Open worker'
      )!
    )
    expect(openWorker).toHaveBeenCalledTimes(1)
  })

  it('wires older-host Deny and stop to onCancel and sends typed reply with Deny', async () => {
    const sent: [string, string | undefined][] = []
    const onCancel = vi.fn(async () => true)
    const perm = project({}, 'claude', false)
    act(() =>
      root.render(
        <MobileNativeChatPermission
          permission={perm}
          onRespond={async (s, w) => (sent.push([s, w]), true)}
          onCancel={onCancel}
        />
      )
    )
    click(q('[data-testid="approval-card-more"]'))
    click(container.querySelectorAll<HTMLElement>('[role="menuitem"]')[1]!)
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1))

    act(() =>
      root.render(
        <MobileNativeChatPermission
          key="reply"
          permission={perm}
          onRespond={async (s, w) => (sent.push([s, w]), true)}
        />
      )
    )
    const input = container.querySelector<HTMLTextAreaElement>('textarea')!
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setter.call(input, 'Use ls instead')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(texts('[data-testid="native-chat-approval-actions"] [role="button"]')).toEqual([])
    await act(async () => q('[aria-label="Deny and send"]').click())
    expect(sent).toEqual([[expect.stringContaining('%22deny%22'), 'Use ls instead']])
  })

  it('routes cancelDismissesOnly only to claude, claude-agent-teams, and pi; omp keeps onCancel in ⋯', async () => {
    for (const agent of ['claude', 'claude-agent-teams', 'pi'] as const) {
      expect(project({}, agent, true).cancelDismissesOnly).toBe(true)
    }
    for (const agent of ['omp', 'prime-agent', 'codex', 'opencode'] as const) {
      expect(project({}, agent, true).cancelDismissesOnly).toBeUndefined()
    }
    const onCancel = vi.fn(async () => true)
    act(() =>
      root.render(
        <MobileNativeChatPermission
          permission={project({}, 'omp', true)}
          onRespond={async () => true}
          onCancel={onCancel}
        />
      )
    )
    click(q('[data-testid="approval-card-more"]'))
    const items = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    expect(items).toHaveLength(2)
    expect(items[1]!.disabled).toBe(false)
    click(items[1]!)
    await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1))
  })

  it('keeps an enabled onCancel menu action for newer-host unknown subjects that also include a cancel option', async () => {
    const unknownWithCancel = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests an unknown newer-host subject kind, which is branded at the type level.
      subject: { kind: 'future_subject' } as StructuredApprovalItem['body']['subject'],
      options: [...baseOptions, { id: 'cancel', label: 'Stop' }]
    }
    for (const agent of ['codex', 'claude'] as const) {
      const sent: string[] = []
      const onCancel = vi.fn(async () => true)
      act(() =>
        root.render(
          <MobileNativeChatPermission
            key={agent}
            permission={project(unknownWithCancel, agent, true)}
            onRespond={async (s) => (sent.push(s), true)}
            onCancel={onCancel}
          />
        )
      )
      click(q('[data-testid="approval-card-more"]'))
      const items = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      expect(items).toHaveLength(1)
      expect(items[0]!.disabled).toBe(false)
      click(items[0]!)
      await vi.waitFor(() => expect(onCancel).toHaveBeenCalledTimes(1))
      expect(sent).toEqual([])
    }
  })
})
