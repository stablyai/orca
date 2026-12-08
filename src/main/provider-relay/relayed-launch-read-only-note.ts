import type { ReadOnlySessionMode } from '../bots/bot-look-around-policy'

const READONLY_NOTE = 'readonly='

/** The launch-note word for the read-only enforcement a kept agent was spawned under. */
export function readOnlyLaunchNoteWord(mode: ReadOnlySessionMode | null | undefined): string {
  return `${READONLY_NOTE}${mode ?? 'none'}`
}

/** The kept agent was spawned under other read-only enforcement than `mode`; a note from a build
 *  that wrote no such word was spawned with none. */
export function keptReadOnlyOutgrown(
  note: string | undefined,
  mode: ReadOnlySessionMode | null | undefined
): boolean {
  const word = note?.split(' ').find((each) => each.startsWith(READONLY_NOTE))
  return (word ?? readOnlyLaunchNoteWord(null)) !== readOnlyLaunchNoteWord(mode)
}
