// What the sender reads when the receiving bot answers its request, and whether that answer goes
// beyond the sender's own chat as its final message.
import { BOT_QUIET_MARKER } from '../../../shared/bot-quiet-result'
import { answerStaysOnCard, askersOf, type BotRequestRecord } from './bot-request-view'

// The owner's own chat shows the answer on the request's card; the bot adds only what is new.
const ON_THE_CARD =
  "Your owner already sees this answer on its card, so don't repeat, quote or summarize it."
const onlyWhatsNew = (shown: string) =>
  `Write only what ${shown} doesn't say: what you do next with it, or where it conflicts with your own work, in one line; with nothing new, just do the next step.`

/** Whether the sender passes a bot's answer on as its final message: the one reading of
 *  `botAnswerView` whose answer goes beyond the sender's own chat. */
export function botAnswerPassedOn(
  record: BotRequestRecord,
  posted: boolean,
  shownInRoom = false
): boolean {
  return (
    !shownInRoom &&
    record.purpose !== 'question' &&
    !posted &&
    !record.answersRequest &&
    (Boolean(record.group) || !answerStaysOnCard(record))
  )
}

/** Whether the sender's final message for this answer reaches no one: an answer to its question
 *  wakes it to finish the job, which answers whoever asked for it. */
export function botAnswerStaysInOrca(
  record: BotRequestRecord,
  posted: boolean,
  shownInRoom = false
): boolean {
  return record.purpose !== 'question' && !botAnswerPassedOn(record, posted, shownInRoom)
}

/** What the sender reads beside the receiving bot's reply. A group room that shows the answer on
 *  the answering member's turn plays the card's part; one that couldn't leaves it to the sender. */
export function botAnswerView(
  record: BotRequestRecord,
  posted: boolean,
  shownInRoom = false
): Record<string, string> {
  const owners = !record.group && answerStaysOnCard(record)
  const inRoom = `The room already shows this answer on ${record.toBotName}'s turn, so don't repeat, quote or summarize it.`
  const next = shownInRoom
    ? record.purpose === 'question'
      ? `${inRoom} Finish the job with it. ${onlyWhatsNew('the room')}`
      : `${inRoom} ${onlyWhatsNew('the room')}`
    : record.purpose === 'question'
      ? owners
        ? `${ON_THE_CARD} Finish the job with it. ${onlyWhatsNew('the card')}`
        : 'Finish the job with this answer.'
      : botAnswerPassedOn(record, posted)
        ? `Pass this answer on to ${askersOf(record)} as your final message.`
        : posted
          ? `${record.toBotName} already posted its answer where it was asked, so don't post it again; stay silent with ${BOT_QUIET_MARKER}.`
          : owners
            ? `${ON_THE_CARD} ${onlyWhatsNew('the card')}`
            : "Check which request this result belongs to. If it answers an outstanding question from another chat, use orca orchestration reply --id <original-question-id> --body '<answer>'. A final chat message alone does not answer agent mail."
  return { from: record.toBotName, answers: `your ${record.purpose}`, next }
}
