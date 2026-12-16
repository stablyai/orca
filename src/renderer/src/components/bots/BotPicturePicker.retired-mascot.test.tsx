// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotPicturePicker } from './BotPicturePicker'
import { readAvatarCapability, refreshAvatarCapability } from './avatar-generation-capability-store'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'api')
})

describe('BotPicturePicker on a retired mascot', () => {
  it('keeps the bot on S2 and lets it wear an outfit', async () => {
    // A ready agent: Generate never takes the retired mascot's tile.
    Reflect.set(window, 'api', {
      avatarGeneration: {
        capability: async () => ({ agents: [{ agent: 'codex', status: 'ready' }] })
      }
    })
    refreshAvatarCapability()
    await waitFor(() => expect(readAvatarCapability()).toHaveLength(1))
    const onChange = vi.fn()
    const onOutfitChange = vi.fn()
    render(
      <TooltipProvider>
        <BotPicturePicker
          value={{ kind: 'custom' }}
          custom={{
            src: 'data:image/svg+xml,S2',
            fallback: '',
            after: 4,
            description: 'Current picture',
            mascot: 'S2'
          }}
          onChange={onChange}
          onUpload={() => {}}
          color="#f4c4cf"
          onColorChange={() => {}}
          outfit={null}
          onOutfitChange={onOutfitChange}
        />
      </TooltipProvider>
    )
    expect(document.querySelector('[data-position="current"]')?.getAttribute('data-face')).toBe(
      'custom'
    )
    fireEvent.click(screen.getByRole('button', { name: 'Outfit' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Tie' }))

    expect(onOutfitChange).toHaveBeenCalledWith('tie')
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('BotPicturePicker with no image agent found', () => {
  it('still offers Generate, and Esc puts the colors back', async () => {
    Reflect.set(window, 'api', { avatarGeneration: { capability: async () => ({ agents: [] }) } })
    render(
      <TooltipProvider>
        <BotPicturePicker
          value={{ kind: 'mascot', index: 0 }}
          custom={null}
          onChange={() => {}}
          onUpload={() => {}}
          color={null}
          onColorChange={() => {}}
        />
      </TooltipProvider>
    )
    const generate = screen.getByRole('button', { name: 'Generate', pressed: false })
    fireEvent.click(generate)
    const field = screen.getByRole('textbox', { name: 'Picture description' })
    fireEvent.change(field, { target: { value: 'a fox' } })

    await waitFor(() => expect(readAvatarCapability()).toEqual([]))
    expect(screen.getByText('Needs Codex or Grok signed in.')).toBeTruthy()
    const send = screen.getAllByRole('button', { name: 'Generate' }).find((b) => b !== generate)
    expect(send?.hasAttribute('disabled')).toBe(true)
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(generate.getAttribute('aria-pressed')).toBe('false')
  })
})
