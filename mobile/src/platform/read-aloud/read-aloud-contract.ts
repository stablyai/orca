/** The phone's voice as a reply's Read aloud button uses it. */
export type ReadAloudEngine = {
  available: boolean
  /** Resolves when the voice finishes or is stopped; rejects when it can't speak. */
  speak: (text: string) => Promise<void>
  stop: () => void
  /** Called inside a tap, for a voice that will first speak without one (a voice call). */
  prime?: () => void
}
