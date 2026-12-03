// Generate for a bot not yet made (New bot, Import): kept by the dialog so its prompt draft survives
// closing the popover; closing the popover or pressing Create cancels any run and discards any preview.
import { useEffect, useRef } from 'react'
import { useGenerateFace, type GenerateFace } from './AvatarGenerateFace'
import { useBotAvatarIntakeState, type BotAvatarIntake } from './use-bot-avatar-intake'
import type { NewBotPicture } from './use-new-bot-picture'

function useNewBotGenerateFace(picture: NewBotPicture, intake: BotAvatarIntake): GenerateFace {
  // A picture taken in after Generate was asked for keeps the slot.
  const generateTurn = useRef<(() => boolean) | null>(null)
  return useGenerateFace(
    () => generateTurn.current?.() ?? true,
    () => {
      generateTurn.current = intake.claim()
    },
    {
      owner: () => ({ kind: 'draft', key: picture.choiceKey }),
      draft: picture.descriptionDraft
    }
  )
}

/** New bot's picture intake, for pictures pasted, dropped or uploaded in the dialog and the picture
 *  popover alike (none while Create runs, which has taken the picture), and its Generate face, which
 *  takes turns with it. */
export function useNewBotDialogPicture(
  picture: NewBotPicture,
  creating: boolean
): { intake: BotAvatarIntake; face: GenerateFace } {
  const intake = useBotAvatarIntakeState({
    onPicture: picture.placeUpload,
    undoable: false,
    disabled: creating
  })
  const face = useNewBotGenerateFace(picture, intake)
  const latestFace = useRef(face)
  useEffect(() => {
    latestFace.current = face
  })
  // A picture taken in is the newest choice even with the picker closed: cancel any run and drop any preview.
  const takenAtMount = useRef(intake.taken)
  useEffect(() => {
    if (intake.taken !== takenAtMount.current) {
      latestFace.current.dismiss()
    }
  }, [intake.taken])
  return { intake, face }
}
