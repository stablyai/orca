// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useGenerateFace } from './AvatarGenerateFace'
import { BotPicturePicker } from './BotPicturePicker'
import { readAvatarCapability, refreshAvatarCapability } from './avatar-generation-capability-store'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'api')
})

function Picker(
  props: Omit<React.ComponentProps<typeof BotPicturePicker>, 'generate'>
): React.JSX.Element {
  const generate = useGenerateFace(() => {}, { owner: () => ({ kind: 'draft', key: 'draft-1' }) })
  return <BotPicturePicker {...props} generate={generate} />
}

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
        <Picker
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
