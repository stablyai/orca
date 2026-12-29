// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  COMMAND_HOVER_MAX_CHARS,
  COMMAND_HOVER_MAX_LINES
} from '#shared/native-chat/tools/native-chat-command-hover-preview'
import type {
  NativeChatToolCallBlock,
  NativeChatToolResultBlock
} from '#shared/native-chat/native-chat-types'
import { NativeChatToolLine } from './NativeChatToolLine'
import { NativeChatToolRun } from '../runs/NativeChatToolRun'

const LONG_COMMAND = [
  'node scripts/run-orchestration.mjs',
  '--task "Review all failing checks and repair"',
  '--scope "backend/api,frontend/ui"',
  '--notes "Line 4 details"',
  `--brief "${'detailed task brief segment '.repeat(25)}"`
].join('\n')

function makeCommandCall(command: string): NativeChatToolCallBlock {
  return {
    type: 'tool-call',
    name: 'bash',
    callId: 'call-cmd-1',
    input: { command }
  }
}

describe('NativeChatToolLine and NativeChatToolRun command hover tooltips', () => {
  let writeClipboardText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>
  let originalApi: unknown

  beforeEach(() => {
    originalApi = Reflect.get(window, 'api')
    writeClipboardText = vi.fn(async () => {})
    Reflect.set(window, 'api', {
      ui: {
        writeClipboardText
      }
    })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
  })

  afterEach(() => {
    cleanup()
    Reflect.set(window, 'api', originalApi)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('shows a bounded hover tooltip instead of a raw 4000-char title and supports expand + copy', async () => {
    const block = makeCommandCall(LONG_COMMAND)
    const result: NativeChatToolResultBlock = {
      type: 'tool-result',
      callId: 'call-cmd-1',
      output: 'ok'
    }

    const { container } = render(
      <TooltipProvider delayDuration={0}>
        <NativeChatToolLine block={block} result={result} hasDiffRow={false} />
      </TooltipProvider>
    )

    const toggle = container.querySelector('button[type="button"]')
    expect(toggle).not.toBeNull()
    expect(toggle?.getAttribute('title')).toBeNull()
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')

    if (!(toggle instanceof HTMLElement)) {
      throw new Error('Expected toggle button')
    }

    fireEvent.focus(toggle)

    await waitFor(() => {
      const preview = document.body.querySelector('[data-native-chat-command-tooltip-preview]')
      expect(preview).not.toBeNull()
      const previewText = preview?.textContent ?? ''
      expect(previewText.endsWith('…')).toBe(true)
      expect(previewText.length).toBeLessThanOrEqual(COMMAND_HOVER_MAX_CHARS)
      expect(previewText.split('\n').length).toBeLessThanOrEqual(COMMAND_HOVER_MAX_LINES)
      expect(previewText).not.toContain('detailed task brief segment')
      expect(document.body.textContent).toContain('Click to view full command')
    })

    fireEvent.click(toggle)

    await waitFor(() => {
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(document.body.querySelector('[data-native-chat-command-tooltip]')).toBeNull()
      const code = container.querySelector('[data-native-chat-code-content]')
      expect(code?.textContent).toContain('detailed task brief segment')
    })

    const copyButton = screen.getByRole('button', { name: 'Copy command' })
    fireEvent.click(copyButton)

    await waitFor(() => {
      expect(writeClipboardText).toHaveBeenCalledWith(LONG_COMMAND)
    })
  })

  it('uses the compact hover tooltip on single-command NativeChatToolRun headers', async () => {
    const block = makeCommandCall(LONG_COMMAND)
    const result: NativeChatToolResultBlock = {
      type: 'tool-result',
      callId: 'call-cmd-1',
      output: 'done'
    }

    const { container } = render(
      <TooltipProvider delayDuration={0}>
        <NativeChatToolRun blocks={[block, result]} expandSignal={false} />
      </TooltipProvider>
    )

    const headerButton = container.querySelector('button[aria-expanded]')
    expect(headerButton).not.toBeNull()
    if (!(headerButton instanceof HTMLElement)) {
      throw new Error('Expected tool run header button')
    }
    expect(headerButton.getAttribute('title')).toBeNull()
    expect(headerButton.getAttribute('aria-expanded')).toBe('false')

    fireEvent.focus(headerButton)

    await waitFor(() => {
      const preview = document.body.querySelector('[data-native-chat-command-tooltip-preview]')
      expect(preview).not.toBeNull()
      expect((preview?.textContent ?? '').length).toBeLessThanOrEqual(COMMAND_HOVER_MAX_CHARS)
      expect(preview?.textContent?.endsWith('…')).toBe(true)
    })

    fireEvent.click(headerButton)

    await waitFor(() => {
      expect(headerButton.getAttribute('aria-expanded')).toBe('true')
      expect(document.body.querySelector('[data-native-chat-command-tooltip]')).toBeNull()
    })
  })

  it('bounds native title fallbacks on non-command rows', () => {
    const block: NativeChatToolCallBlock = {
      type: 'tool-call',
      name: 'grep',
      callId: 'call-other-1',
      input: {
        pattern: ['pattern-line-1', 'line-2', 'line-3', 'line-4', 'overflow '.repeat(40)].join('\n')
      }
    }
    const result: NativeChatToolResultBlock = {
      type: 'tool-result',
      callId: 'call-other-1',
      output: '0 matches'
    }

    const { container } = render(
      <TooltipProvider delayDuration={0}>
        <NativeChatToolLine block={block} result={result} hasDiffRow={false} />
      </TooltipProvider>
    )

    const titledSpan = container.querySelector('span[title]')
    const title = titledSpan?.getAttribute('title') ?? ''
    expect(title.length).toBeGreaterThan(0)
    expect(title.length).toBeLessThanOrEqual(COMMAND_HOVER_MAX_CHARS)
    expect(title.endsWith('…')).toBe(true)
  })

  it('keeps the trigger mounted when transitioning between null and non-null commands', async () => {
    const { NativeChatCommandTooltip } = await import('./NativeChatCommandTooltip')
    const { rerender, getByRole } = render(
      <TooltipProvider delayDuration={0}>
        <NativeChatCommandTooltip command="echo hi" canExpand>
          <button type="button">Trigger</button>
        </NativeChatCommandTooltip>
      </TooltipProvider>
    )
    const initialButton = getByRole('button', { name: 'Trigger' })
    rerender(
      <TooltipProvider delayDuration={0}>
        <NativeChatCommandTooltip command={null} canExpand>
          <button type="button">Trigger</button>
        </NativeChatCommandTooltip>
      </TooltipProvider>
    )
    expect(getByRole('button', { name: 'Trigger' })).toBe(initialButton)
    rerender(
      <TooltipProvider delayDuration={0}>
        <NativeChatCommandTooltip command="echo hi again" canExpand>
          <button type="button">Trigger</button>
        </NativeChatCommandTooltip>
      </TooltipProvider>
    )
    expect(getByRole('button', { name: 'Trigger' })).toBe(initialButton)
  })
})
