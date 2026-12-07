// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { ForcedColorsPalette } from '@/lib/terminal/appearance/forced-colors-terminal-theme'
import { useAppStore } from '@/store/index'
import { AgentTerminalPreview } from './AgentTerminalPreview'

const preview = vi.hoisted(() => ({
  // Never settles: the test only counts how often the preview connects.
  connect: vi.fn(() => new Promise<never>(() => {})),
  input: vi.fn(),
  ack: vi.fn(),
  unsubscribe: vi.fn(async () => {}),
  onData: vi.fn(() => () => {})
}))
vi.mock('./transport/terminal-preview-api', () => ({ terminalPreviewApiFor: () => preview }))
vi.mock('./geometry/preview-grid-claim', () => ({
  createPreviewGridClaim: () => ({ schedule: () => {}, dispose: () => {} })
}))
vi.mock('./geometry/preview-terminal-box-fit', () => ({
  createPreviewBoxFit: () => ({ schedule: () => {}, dispose: () => {} })
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
const forced = vi.hoisted((): { current: ForcedColorsPalette | null } => ({ current: null }))
vi.mock('@/hooks/theme/use-forced-colors-palette', () => ({
  useForcedColorsPalette: () => forced.current
}))

afterEach(() => {
  cleanup()
  forced.current = null
})

it('keeps the preview connected when the OS turns forced colors on and off', () => {
  useAppStore.setState({ settings: getDefaultSettings('/home/test') })
  const { rerender } = render(<AgentTerminalPreview ptyId="pty-forced-colors" />)
  expect(preview.connect).toHaveBeenCalledTimes(1)
  forced.current = {
    dark: true,
    canvas: '#000000',
    canvasText: '#ffffff',
    highlight: '#1aebff',
    highlightText: '#000000'
  }
  act(() => rerender(<AgentTerminalPreview ptyId="pty-forced-colors" />))
  forced.current = null
  act(() => rerender(<AgentTerminalPreview ptyId="pty-forced-colors" />))
  expect(preview.connect).toHaveBeenCalledTimes(1)
})
