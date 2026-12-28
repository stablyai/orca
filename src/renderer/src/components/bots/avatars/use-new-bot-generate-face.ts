// The Generate face of a bot not yet made (New bot, Import): kept by the dialog, above the picker's
// popover, so a run goes on with it closed and, after Create, follows the bot made.
import { botRefKey } from '@/lib/bot-hosts'
import { useGenerateFace, type GenerateFace } from './AvatarGenerateFace'
import { readyForToast } from './avatar-generation-request-apply'
import { setWaitingPicture } from './avatar-generation-requests'
import { noteBotPictureChoice } from './bot-picture-ops'
import { useBotAvatarIntakeState, type BotAvatarIntake } from './use-bot-avatar-intake'
import type { NewBotPicture } from './use-new-bot-picture'
import type { Bot } from '../../../../../shared/bot-types'

function useNewBotGenerateFace(picture: NewBotPicture): GenerateFace {
  return useGenerateFace(() => {}, {
    owner: () => ({ kind: 'draft', key: picture.choiceKey }),
    background: true,
    draft: picture.descriptionDraft
  })
}

/** For an intake's `onTake`: a picture taken in is a choice for the dialog's bot from the moment it
 *  starts being read. */
function draftPictureTake(pictureKey: string): () => () => void {
  return () => {
    noteBotPictureChoice(pictureKey)
    return () => {}
  }
}

/** New bot's picture intake, for pictures pasted, dropped or uploaded in the dialog and the picture
 *  popover alike (none while Create runs, which has taken the picture), and its Generate face. */
export function useNewBotDialogPicture(
  picture: NewBotPicture,
  creating: boolean
): { intake: BotAvatarIntake; face: GenerateFace } {
  const face = useNewBotGenerateFace(picture)
  const intake = useBotAvatarIntakeState({
    // The newer choice: a generated picture still waiting is discarded.
    onPicture: (png, variants) => {
      face.settle()
      picture.placeUpload(png, variants)
    },
    undoable: false,
    onTake: draftPictureTake(picture.choiceKey),
    disabled: creating
  })
  return { intake, face }
}

/** Create takes the picture shown now: a run still going, or a picture not yet decided on, follows the
 *  bot the returned call's create makes, and stays with the dialog when it makes none. */
export function followedByPicture(
  face: GenerateFace,
  target: Parameters<GenerateFace['handOff']>[0]
): <T extends Bot | null>(create: Promise<T>) => Promise<T> {
  const handOff = face.handOff(target)
  const undecided = face.waiting
  return (create) =>
    create.then(
      (bot) => {
        if (bot) {
          if (undecided) {
            setWaitingPicture(botRefKey(bot), undecided)
            readyForToast(bot, bot.name)
          }
          handOff?.created(bot)
        } else {
          handOff?.failed()
        }
        return bot
      },
      (error: unknown) => {
        handOff?.failed()
        throw error
      }
    )
}
