// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useGenerateFace } from './AvatarGenerateFace'
import { BotPicturePicker, type BotPictureCustom } from './BotPicturePicker'
import { resetAvatarRequestsForTests, setWaitingPicture } from './avatar-generation-requests'

const DRAFT = 'draft-1'
const MADE = { png: 'TkVX', description: 'a fox' }

let refuse: () => void = () => {}

/** Shows an upload at once, as the bot's settings do, and puts the previous picture back when refused. */
function Picker(): React.JSX.Element {
  const [custom, setCustom] = useState<BotPictureCustom | null>(null)
  refuse = () => setCustom(null)
  const generate = useGenerateFace(() => {}, { owner: () => ({ kind: 'draft', key: DRAFT }) })
  return (
    <TooltipProvider>
      <BotPicturePicker
        value={custom ? { kind: 'custom' } : { kind: 'mascot', index: 0 }}
        custom={custom}
        onChange={() => {}}
        onUpload={(png, after) =>
          setCustom({ src: `data:image/png;base64,${png}`, fallback: '', after, description: '' })
        }
        onUndo={() => {}}
        generate={generate}
      />
    </TooltipProvider>
  )
}

const shows = (name: string): boolean => screen.queryByRole('button', { name }) !== null

afterEach(() => {
  cleanup()
  resetAvatarRequestsForTests()
})

it('says the picture was updated while a used one saves, and never again once that is refused', () => {
  render(<Picker />)
  act(() => setWaitingPicture(DRAFT, MADE))
  fireEvent.click(screen.getByRole('button', { name: 'Use' }))
  expect(shows('Undo')).toBe(true)

  act(() => refuse())
  expect(shows('Use')).toBe(true)
  expect(shows('Undo')).toBe(false)

  fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
  expect(shows('Undo')).toBe(false)
})
