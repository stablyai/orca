// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type {
  SessionOptionsCliUpdate,
  SessionOptionSelectChoice
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatModelCombobox } from './NativeChatModelCombobox'

const { copyAgentCliUpdateCommand, openAppHttpLink } = vi.hoisted(() => ({
  copyAgentCliUpdateCommand: vi.fn(),
  openAppHttpLink: vi.fn()
}))
vi.mock('@/components/status-bar/updates/AgentCliUpdateList', () => ({ copyAgentCliUpdateCommand }))
vi.mock('@/lib/browser/navigation/app-http-link-open', () => ({
  openAppHttpLink,
  registerAppHttpLinkStateAccessor: vi.fn()
}))

const CODEX: SessionOptionSelectChoice[] = [{ value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' }]
const CLAUDE: SessionOptionSelectChoice[] = [{ value: 'claude-sonnet-5', label: 'Sonnet 5' }]
const ASTRA = [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', minVersion: '0.173.0' }]
const OPUS = [{ id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' }]
const noop = vi.fn()
const mk = (patch: Partial<SessionOptionsCliUpdate>): SessionOptionsCliUpdate => ({
  agent: 'codex',
  models: [],
  runnable: true,
  manual: null,
  phase: 'idle',
  start: noop,
  openFailure: noop,
  ...patch
})
const combo = (choices: SessionOptionSelectChoice[], cliUpdate?: SessionOptionsCliUpdate) => (
  <TooltipProvider>
    <NativeChatModelCombobox
      choices={choices}
      currentValue={choices[0]?.value}
      readOnly={false}
      readOnlyReason={null}
      busy={false}
      onSelect={noop}
      cliUpdate={cliUpdate}
    />
  </TooltipProvider>
)
const promptEl = (agent: string) => document.querySelector(`[data-cli-update-prompt="${agent}"]`)

beforeEach(() => {
  copyAgentCliUpdateCommand.mockReset().mockResolvedValue(true)
  openAppHttpLink.mockReset()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('NativeChatModelCliUpdatePrompt', () => {
  it('renders a top-of-list section with muted rows across idle, running, and failed phases', () => {
    const start = vi.fn()
    const openFailure = vi.fn()
    const base = mk({
      models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', minVersion: '0.169.1' }, ...ASTRA],
      start,
      openFailure
    })
    const { rerender } = render(combo(CODEX, base))
    const el = promptEl('codex')!
    expect(document.querySelector('[cmdk-list]')!.contains(el)).toBe(true)
    expect(el.textContent).toContain('Requires Codex CLI 0.173.0+')
    expect(el.textContent).not.toContain('+1')
    expect([...el.querySelectorAll('[data-cli-update-model]')].map((n) => n.textContent)).toEqual([
      'GPT-6.2-Sol',
      'GPT-6.3-Astra'
    ])
    expect(document.querySelector('[cmdk-item][data-value^="cli-update:"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    expect(start).toHaveBeenCalledTimes(1)

    rerender(combo(CODEX, { ...base, phase: 'running' }))
    expect(screen.getByRole('button', { name: 'Updating…' }).hasAttribute('disabled')).toBe(true)

    rerender(combo(CODEX, { ...base, phase: 'failed' }))
    const retry = screen.getByRole('button', { name: 'Retry' })
    const failed = screen.getByRole('button', { name: 'Update failed: view error' })
    expect(retry.compareDocumentPosition(failed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(failed.getAttribute('data-variant')).toBe('ghost-destructive')
    fireEvent.click(retry)
    expect(start).toHaveBeenCalledTimes(2)
    fireEvent.click(failed)
    expect(openFailure).toHaveBeenCalledTimes(1)
  })

  it('handles manual Copy/Open, stale copy cancellation, Homebrew @latest lag, and generic lag', async () => {
    vi.useFakeTimers()
    const cmd = 'npm i -g @openai/codex@latest'
    const { rerender } = render(
      combo(CODEX, mk({ models: ASTRA, runnable: false, manual: { command: cmd } }))
    )
    const copyBtn = screen.getByRole('button', { name: 'Copy' })
    await act(async () => fireEvent.click(copyBtn))
    expect(copyAgentCliUpdateCommand).toHaveBeenCalledWith(cmd, expect.any(Function), {
      announce: false
    })
    expect(copyBtn.textContent).toBe('Copied')
    act(() => vi.advanceTimersByTime(1200))
    expect(copyBtn.textContent).toBe('Copy')
    let finishFirst!: (ok: boolean) => void
    copyAgentCliUpdateCommand.mockImplementationOnce(
      () => new Promise<boolean>((r) => (finishFirst = r))
    )
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    rerender(combo(CODEX, mk({ models: ASTRA, runnable: false, manual: { command: 'cmd-b' } })))
    await act(async () => {
      finishFirst(true)
      await Promise.resolve()
    })
    expect(screen.getByRole('button', { name: 'Copy' }).textContent).toBe('Copy')
    const url = 'https://example.com/dsh'
    rerender(combo(CODEX, mk({ agent: 'dsh', models: ASTRA, runnable: false, manual: { url } })))
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(openAppHttpLink).toHaveBeenCalledWith(
      url,
      expect.objectContaining({ event: expect.anything() })
    )
    const switchCommand =
      'brew uninstall --cask claude-code && brew install --cask claude-code@latest'
    const claudeLag = {
      agent: 'claude' as const,
      installedVersion: '2.1.275',
      channelLatestVersion: '2.1.275',
      models: OPUS,
      switchCommand
    }
    rerender(combo(CLAUDE, mk({ agent: 'claude', runnable: false, channelLag: claudeLag })))
    expect(promptEl('claude')?.textContent).toContain('Switch to claude-code@latest')
    expect(
      promptEl('claude')?.querySelector('[data-cli-update-model="claude-opus-5-5"]')?.textContent
    ).toBe('Opus 5.5')
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Copy' })))
    expect(copyAgentCliUpdateCommand).toHaveBeenCalledWith(switchCommand, expect.any(Function), {
      announce: false
    })
    const codexLag = {
      agent: 'codex' as const,
      installedVersion: '0.172.0',
      channelLatestVersion: '0.172.0',
      models: ASTRA
    }
    rerender(combo(CODEX, mk({ runnable: false, channelLag: codexLag })))
    expect(promptEl('codex')?.textContent).toContain(
      'Requires Codex CLI 0.173.0+ (channel v0.172.0)'
    )
    expect(promptEl('codex')?.querySelector('button')).toBeNull()
  })

  it('filters gated rows by search query and suppresses CommandEmpty only when a gated model matches', async () => {
    render(combo(CODEX, mk({ models: ASTRA })))
    const input = document.querySelector<HTMLInputElement>('[cmdk-input]')!
    await act(async () => fireEvent.change(input, { target: { value: 'gpt-6.3' } }))
    expect(promptEl('codex')?.querySelector('[data-cli-update-model="gpt-6.3-astra"]')).toBeTruthy()
    expect(screen.queryByText('No models match your search.')).toBeNull()
    await act(async () => fireEvent.change(input, { target: { value: 'totally-unknown-model' } }))
    expect(promptEl('codex')).toBeNull()
    expect(screen.getByText('No models match your search.')).toBeTruthy()
  })

  it('stops Enter on action and error buttons from bubbling to cmdk selection', () => {
    const onSelect = vi.fn()
    const renderWith = (cliUpdate: SessionOptionsCliUpdate) => (
      <TooltipProvider>
        <NativeChatModelCombobox
          choices={CODEX}
          currentValue={undefined}
          readOnly={false}
          readOnlyReason={null}
          busy={false}
          onSelect={onSelect}
          cliUpdate={cliUpdate}
        />
      </TooltipProvider>
    )
    const { rerender } = render(renderWith(mk({ models: ASTRA })))
    const checkEnter = (name: string) => {
      const btn = screen.getByRole('button', { name })
      const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      btn.dispatchEvent(ev)
      expect(ev.defaultPrevented).toBe(false)
      expect(onSelect).not.toHaveBeenCalled()
    }
    checkEnter('Update')
    rerender(
      renderWith(mk({ models: ASTRA, runnable: false, manual: { command: 'codex update' } }))
    )
    checkEnter('Copy')
    rerender(renderWith(mk({ models: ASTRA, phase: 'failed' })))
    checkEnter('Retry')
    checkEnter('Update failed: view error')
  })
})
