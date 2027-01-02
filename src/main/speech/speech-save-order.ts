export type SpeechSaveTurn = { assertCurrent: () => void; land: () => void }

export function createSpeechSaveOrder(): { take: (typedKey?: boolean) => SpeechSaveTurn } {
  let next = 0
  let landed = 0
  return {
    take(typedKey = true): SpeechSaveTurn {
      const number = ++next
      const start = landed
      return {
        assertCurrent() {
          if (typedKey ? landed > number : landed !== start) {
            throw new Error('This changed since you looked, so nothing was saved.')
          }
        },
        land() {
          landed = Math.max(landed, number)
        }
      }
    }
  }
}
