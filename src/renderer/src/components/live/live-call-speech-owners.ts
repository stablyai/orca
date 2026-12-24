import type { LiveLatePhrase, LiveTurnTaking } from '#shared/live/live-turn-taking'

type OwningCall = { turn: LiveTurnTaking; heardAnything: boolean }

/**
 * Which call each speech session belongs to. A closed mic's session keeps its call until its last
 * words are in; `late` is where they go from then on. Only the open session writes into the phrase
 * being heard: a closing one would replace or cut what its successor hears.
 */
export class LiveCallSpeechOwners<Call extends OwningCall> {
  private readonly owners = new Map<string, { call: Call; late: LiveLatePhrase | null }>()

  get(sessionId: string): { call: Call; late: LiveLatePhrase | null } | undefined {
    return this.owners.get(sessionId)
  }

  set(sessionId: string, call: Call): void {
    this.owners.set(sessionId, { call, late: null })
  }

  delete(sessionId: string): void {
    this.owners.delete(sessionId)
  }

  partial(sessionId: string, text: string): void {
    const owner = this.owners.get(sessionId)
    if (owner && !owner.late) {
      owner.call.turn.partial(text)
    }
  }

  final(sessionId: string, text: string): void {
    const owner = this.owners.get(sessionId)
    if (!owner) {
      return
    }
    owner.call.heardAnything = true
    if (owner.late) {
      owner.late.final(text)
    } else {
      owner.call.turn.final(text)
    }
  }

  pending(sessionId: string, pending: boolean): void {
    const owner = this.owners.get(sessionId)
    if (!owner || owner.late) {
      return
    }
    owner.call.turn.speech(pending)
    // Nothing is pending and no final came: the phrase held no words after all.
    if (!pending && owner.call.turn.segments.some((segment) => !segment.final)) {
      owner.call.turn.final('')
    }
  }
}
