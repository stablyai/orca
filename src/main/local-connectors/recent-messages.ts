import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

const RECENT_MAX_CHARS = 2000

/** The last messages of each place, so that whoever is asked there knows what the talk was about.
 *  In memory only: most of them were not meant for the assistant. */
export class RecentMessages<Message extends { text: string }> {
  /** Oldest first, and the place that was written in last at the end. */
  readonly places = new Map<string, Message[]>()

  constructor(
    private readonly maxMessages = 20,
    private readonly maxPlaces = 256,
    /** What stays of a place's messages, oldest first. */
    private readonly newest = (list: Message[], max: number): Message[] => list.slice(-max)
  ) {}

  /** `kept`: what stays of the messages before it. `aside`: takes no other place's room, nor makes
   *  this one count as written in. */
  push(place: string, kept: readonly Message[], message: Message, aside = false): void {
    if (aside && !this.places.has(place) && this.places.size >= this.maxPlaces) {
      return
    }
    const { text } = message
    const clipped =
      text.length > RECENT_MAX_CHARS
        ? { ...message, text: `${sliceAtCodeUnitLimit(text, RECENT_MAX_CHARS - 1)}…` }
        : message
    if (!aside) {
      this.places.delete(place)
    }
    this.places.set(place, this.newest([...kept, clipped], this.maxMessages))
    while (this.places.size > this.maxPlaces) {
      this.places.delete(this.places.keys().next().value!)
    }
  }
}
