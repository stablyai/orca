import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

/** A quick start shows nothing, so the notice never flashes; a slower one says it is coming. */
const STARTING_NOTICE_DELAY_MS = 500
/** How long the spinner may claim the chat is starting before saying only that it is still on
 *  its way: the outcome is unknown here, so it promises nothing but where to look later. */
const STARTING_NOTICE_EXPIRY_MS = 20_000
/** One notice, whichever chat it is about, so a stable entry is announced, never a stack. */
const STARTING_NOTICE_ID = 'bot-chat-starting'

type Generation = {
  timer: ReturnType<typeof setTimeout> | null
  shown: boolean
}

/** The latest start, the only one the notice speaks for; older ones still open when they finish. */
let current: Generation | null = null

function clearTimer(generation: Generation): void {
  if (generation.timer !== null) {
    clearTimeout(generation.timer)
    generation.timer = null
  }
}

function showStarting(generation: Generation, botName: string): void {
  generation.shown = true
  toast.loading(translate('bots.chatOpen.starting', 'Starting chat…'), { id: STARTING_NOTICE_ID })
  generation.timer = setTimeout(() => {
    generation.timer = null
    // No spinner and no failure claim: this computer cannot know what the host did.
    toast(
      translate(
        'bots.chatOpen.stillStarting',
        "Still starting {{name}}'s chat. You can find it in the bot's chats when the host finishes.",
        { name: botName }
      ),
      { id: STARTING_NOTICE_ID }
    )
  }, STARTING_NOTICE_EXPIRY_MS)
}

/**
 * Begins one bot chat start as the latest: the "Starting chat…" notice now speaks for it alone,
 * shown once the start has taken a moment (at once if an earlier start's notice is already up).
 * The returned release ends it when its start settles or the user moves on. A release after a
 * newer start began touches nothing, so it never hides the newer start's notice. Safe to call
 * more than once.
 */
export function beginBotChatStart(botName: string): () => void {
  const previous = current
  const generation: Generation = { timer: null, shown: false }
  current = generation
  if (previous) {
    clearTimer(previous)
  }
  if (previous?.shown) {
    showStarting(generation, botName)
  } else {
    generation.timer = setTimeout(() => {
      generation.timer = null
      showStarting(generation, botName)
    }, STARTING_NOTICE_DELAY_MS)
  }
  return () => {
    clearTimer(generation)
    if (current !== generation) {
      return
    }
    current = null
    if (generation.shown) {
      toast.dismiss(STARTING_NOTICE_ID)
    }
  }
}
