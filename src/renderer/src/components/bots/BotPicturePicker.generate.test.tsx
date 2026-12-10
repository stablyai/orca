// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { MAX_BOT_AVATAR_SOURCE_BYTES } from '../../../../shared/bot-avatar'
import type { AvatarGenerationCapability } from '../../../../shared/avatar-generation/avatar-generation-contract'
import { BotPicturePicker } from './BotPicturePicker'
import { readAvatarCapability, refreshAvatarCapability } from './avatar-generation-capability-store'
import { resetAvatarRequestsForTests } from './avatar-generation-requests'
import { useGenerateFace } from './AvatarGenerateFace'

afterEach(() => {
  cleanup()
  resetAvatarRequestsForTests()
  Reflect.deleteProperty(window, 'api')
})

// Like the app's hosts: the face outlives the picker, and its picture lands with the field closed.
function Picker(): React.JSX.Element {
  const face = useGenerateFace(() => {}, undefined, { background: true })
  return (
    <TooltipProvider>
      <BotPicturePicker
        value={{ kind: 'mascot', index: 0 }}
        custom={null}
        onChange={() => {}}
        onUpload={() => {}}
        color={null}
        onColorChange={() => {}}
        generate={face}
      />
    </TooltipProvider>
  )
}

// The toggle; the field's send button shares its name but is not pressable.
const toggle = (pressed: boolean): HTMLElement =>
  screen.getByRole('button', { name: 'Generate', pressed })
const field = (): HTMLElement => screen.getByRole('textbox', { name: 'Picture description' })

// The first case runs before any capability check has answered in this file.
describe('BotPicturePicker Generate', () => {
  it('waits for the first agent check before saying none was found', async () => {
    const answer = Promise.withResolvers<AvatarGenerationCapability>()
    Reflect.set(window, 'api', { avatarGeneration: { capability: () => answer.promise } })
    render(<Picker />)
    fireEvent.click(toggle(false))

    expect(screen.queryByText('Needs Codex or Grok signed in.')).toBeNull()
    await act(async () => answer.resolve({ agents: [] }))
    expect(screen.getByText('Needs Codex or Grok signed in.')).toBeTruthy()
  })

  it('keeps the progress tile while the field is toggled closed during a run', async () => {
    Reflect.set(window, 'api', {
      avatarGeneration: {
        capability: async () => ({ agents: [{ agent: 'codex', status: 'ready' }] }),
        generate: () => new Promise(() => {}),
        cancel: async () => {}
      }
    })
    refreshAvatarCapability()
    await waitFor(() => expect(readAvatarCapability()).toHaveLength(1))
    render(<Picker />)
    fireEvent.click(toggle(false))
    fireEvent.change(field(), { target: { value: 'a fox' } })
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(screen.getByRole('button', { name: 'Cancel generating' })).toBeTruthy()

    fireEvent.click(toggle(true))
    expect(screen.getByRole('button', { name: 'Cancel generating' })).toBeTruthy()
    // No color can be picked under the run: it would drop the picture made.
    expect(screen.queryByRole('group', { name: 'Background color' })).toBeNull()
    fireEvent.click(toggle(false))
    expect(screen.getByRole('button', { name: 'Cancel generating' })).toBeTruthy()
  })

  it('moves focus to the carousel on Esc while the line shows a status', async () => {
    Reflect.set(window, 'api', { avatarGeneration: { capability: async () => ({ agents: [] }) } })
    const { container } = render(<Picker />)
    fireEvent.click(toggle(false))
    const input = container.querySelector('input[type="file"]')
    const tooBig = new File([new Uint8Array(MAX_BOT_AVATAR_SOURCE_BYTES + 1)], 'big.png', {
      type: 'image/png'
    })
    if (input) {
      fireEvent.change(input, { target: { files: [tooBig] } })
    }
    await screen.findByRole('alert')

    field().focus()
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Picture' }))
  })
})
