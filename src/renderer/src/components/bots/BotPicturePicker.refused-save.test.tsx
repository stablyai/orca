// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useGenerateFace } from './AvatarGenerateFace'
import { BotPicturePicker, type BotPictureCustom } from './BotPicturePicker'
import { resetAvatarRequestsForTests, setWaitingPicture } from './avatar-generation-requests'

const DRAFT = 'draft-1'
const MADE = { png: 'TkVX', description: 'a fox' }

function Picker({ custom }: { custom: BotPictureCustom | null }): React.JSX.Element {
  const generate = useGenerateFace(() => {}, { owner: () => ({ kind: 'draft', key: DRAFT }) })
  return (
    <TooltipProvider>
      <BotPicturePicker
        value={custom ? { kind: 'custom' } : { kind: 'mascot', index: 0 }}
        custom={custom}
        onChange={() => {}}
        onUpload={() => {}}
        onUndo={vi.fn()}
        generate={generate}
      />
    </TooltipProvider>
  )
}

afterEach(() => {
  cleanup()
  resetAvatarRequestsForTests()
})

it('says the picture was updated while a used one saves, not once that save is refused', () => {
  const { rerender } = render(<Picker custom={null} />)
  act(() => setWaitingPicture(DRAFT, MADE))
  fireEvent.click(screen.getByRole('button', { name: 'Use' }))

  const saving = { src: `data:image/png;base64,${MADE.png}`, fallback: '', after: 0 }
  rerender(<Picker custom={{ ...saving, description: MADE.description }} />)
  expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeNull()

  // Refused: the previous picture is put back and the generated one waits again.
  rerender(<Picker custom={null} />)
  expect(screen.queryByRole('button', { name: 'Use' })).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
})
