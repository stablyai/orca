// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { AgentCliUpdateGroup } from '../updates/AgentCliUpdateList'
import { EMPTY_RESUME_HOST, type ResumeHostSummary } from './attention-summary'
import type { AttentionUpdateNotice } from './attention-update-notices'
import type { AttentionHostRow } from './StatusBarAttentionPopover'
import {
  StatusBarAttentionPillPresenter,
  resumeAllHosts,
  type StatusBarAttentionHandlers,
  type StatusBarAttentionInput
} from './StatusBarAttentionPill'
import type { AttentionHost } from './use-status-bar-attention'

afterEach(cleanup)

// Invented computers only.
const host = (
  key: string,
  name: string | null,
  summary: Partial<ResumeHostSummary>
): AttentionHostRow => ({
  key,
  name,
  summary: { ...EMPTY_RESUME_HOST, ...summary }
})

const notice = (id: AttentionUpdateNotice['id'], attention: boolean): AttentionUpdateNotice => ({
  id,
  icon: null,
  name: id,
  status: attention ? 'Update failed' : 'Update ready',
  tooltip: 'detail',
  attention,
  count: 1
})

const CLI_GROUPS: AgentCliUpdateGroup[] = [
  {
    hostKey: '',
    label: null,
    rows: ['claude', 'codex'].map((agent) => ({
      hostKey: '',
      agent: agent as 'claude' | 'codex',
      update: {
        agent: agent as 'claude' | 'codex',
        installedVersion: '1.0.0',
        latestVersion: '1.1.0',
        command: `${agent} update`,
        runnable: true
      },
      run: null
    }))
  }
]

function handlers(overrides: Partial<StatusBarAttentionHandlers> = {}) {
  return {
    onOpen: vi.fn(),
    onShowHost: vi.fn(),
    onResumeHost: vi.fn(() => true),
    onRetryHost: vi.fn(() => true),
    onResumeAll: vi.fn((): readonly string[] => []),
    onOpenUpdate: vi.fn(),
    onUpdateCli: vi.fn(),
    onUpdateAllClis: vi.fn(),
    ...overrides
  } satisfies StatusBarAttentionHandlers
}

function renderPill(input: Partial<StatusBarAttentionInput>, h = handlers()) {
  render(
    <TooltipProvider>
      <StatusBarAttentionPillPresenter
        input={{
          hosts: [],
          notices: [],
          cliGroups: [],
          cliFact: null,
          ...input
        }}
        handlers={h}
      />
    </TooltipProvider>
  )
  return h
}

const pill = () => document.querySelector<HTMLButtonElement>('[data-status-bar-attention]')!
const open = () => fireEvent.click(pill())
const popoverOpen = () => pill().getAttribute('aria-expanded') === 'true'

it('renders one pill for CLI updates instead of a separate CLI item', () => {
  renderPill({
    cliGroups: CLI_GROUPS,
    cliFact: { attention: false, count: 2, attentionCount: 0 }
  })
  expect(screen.getAllByRole('button')).toHaveLength(1)
  expect(pill().textContent).toBe('2')
  expect(pill().getAttribute('aria-label')).toBe('2 updates')
  expect(document.body.textContent).not.toMatch(/CLI update/)
})

it('names a lone failed update as needing attention, not "more waiting"', () => {
  renderPill({ notices: [notice('app', true)] })
  expect(pill().getAttribute('aria-label')).toBe('1 update needs attention')
  expect(document.querySelector('[data-attention-dot]')).not.toBeNull()
})

it('names how many of several updates need attention', () => {
  renderPill({
    notices: [notice('app', false), notice('servers', true)],
    cliGroups: CLI_GROUPS,
    cliFact: { attention: true, count: 2, attentionCount: 1 }
  })
  expect(pill().getAttribute('aria-label')).toBe('4 updates, 2 need attention')
})

it('keeps completed or running updates without a dot or attention wording', () => {
  renderPill({ notices: [notice('app', false), notice('skills', false)] })
  expect(pill().getAttribute('aria-label')).toBe('2 updates')
  expect(document.querySelector('[data-attention-dot]')).toBeNull()
})

it('says "more waiting" only when other items wait behind an agent count', () => {
  renderPill({
    hosts: [host('local', null, { pendingIds: ['a'] })],
    notices: [notice('app', true)]
  })
  expect(pill().getAttribute('aria-label')).toBe('1 agent to resume, more waiting')
})

it('reuses the translated "to check" wording for unconfirmed agents', () => {
  renderPill({
    hosts: [host('b', 'build-box', { failureIds: ['x', 'y'], unconfirmed: true })]
  })
  expect(pill().getAttribute('aria-label')).toBe('2 agents to check')
})

it('closes after a Resume the computer took', () => {
  const h = renderPill({
    hosts: [host('b', 'build-box', { pendingIds: ['a'] })]
  })
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Resume, build-box' }))
  expect(h.onResumeHost).toHaveBeenCalledTimes(1)
  expect(h.onResumeHost).toHaveBeenCalledWith('b')
  expect(popoverOpen()).toBe(false)
})

it('stays open and marks the computer busy when its Resume or Retry is refused', () => {
  const h = renderPill(
    {
      hosts: [
        host('b', 'build-box', {
          pendingIds: ['a'],
          failureIds: ['f'],
          retryIds: ['f']
        })
      ]
    },
    handlers({
      onResumeHost: vi.fn(() => false),
      onRetryHost: vi.fn(() => false)
    })
  )
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Resume, build-box' }))
  expect(h.onResumeHost).toHaveBeenCalledTimes(1)
  expect(popoverOpen()).toBe(true)
  expect(screen.getAllByText('Busy')).toHaveLength(2)
  expect(screen.getByRole('status').textContent).toBe('Busy: build-box')
  fireEvent.click(screen.getByRole('button', { name: 'Retry, build-box' }))
  expect(h.onRetryHost).toHaveBeenCalledTimes(1)
  expect(popoverOpen()).toBe(true)
})

it('keeps Resume all open on the computer that refused, after starting the idle one', () => {
  const h = renderPill(
    {
      hosts: [
        host('local', null, { pendingIds: ['a'] }),
        host('b', 'build-box', { pendingIds: ['c'] })
      ]
    },
    handlers({ onResumeAll: vi.fn(() => ['b']) })
  )
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Resume all' }))
  expect(h.onResumeAll).toHaveBeenCalledTimes(1)
  expect(popoverOpen()).toBe(true)
  expect(screen.getByRole('status').textContent).toBe('Busy: build-box')
  expect(screen.getAllByText('Busy')).toHaveLength(1)
})

it('runs the existing update actions from the popover', () => {
  const h = renderPill({
    notices: [notice('servers', false)],
    cliGroups: CLI_GROUPS,
    cliFact: { attention: false, count: 2, attentionCount: 0 }
  })
  open()
  expect(h.onOpen).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: /Update all/ }))
  expect(h.onUpdateAllClis).toHaveBeenCalledTimes(1)
  expect(popoverOpen()).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Open, servers' }))
  expect(h.onOpenUpdate).toHaveBeenCalledWith('servers')
  expect(popoverOpen()).toBe(false)
})

it('starts each pending computer once and reports the ones that refused', () => {
  const start = (accept: boolean) => vi.fn((_ids: readonly string[]) => accept)
  const store = (accept: boolean) => ({
    startNativeChatRestartContinue: start(accept),
    reopenNativeChatRestartOffer: vi.fn(async () => {})
  })
  const idle = store(true)
  const busy = store(false)
  const running = store(true)
  const hosts: AttentionHost[] = [
    { ...host('local', null, { pendingIds: ['a', 'b'] }), store: idle },
    { ...host('b', 'build-box', { pendingIds: ['c'] }), store: busy },
    {
      ...host('s', 'studio-mac', { running: { done: 1, total: 2 } }),
      store: running
    }
  ]
  expect(resumeAllHosts(hosts)).toEqual(['b'])
  expect(idle.startNativeChatRestartContinue).toHaveBeenCalledExactlyOnceWith(['a', 'b'])
  expect(busy.startNativeChatRestartContinue).toHaveBeenCalledExactlyOnceWith(['c'])
  expect(running.startNativeChatRestartContinue).not.toHaveBeenCalled()
})
