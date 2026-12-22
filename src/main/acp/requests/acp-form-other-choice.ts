// A choice field listing this value takes its text from `<key>_other` (Droid's AskUser).
export const OTHER_CHOICE = 'other'

/** The text a choice field's "other" box sends. Droid's AskUser reads `<key>_other` only when the
 *  choice is "other", so a single pick with a note (its values end in "other") goes as "other",
 *  the picked choice's label leading the trimmed note. */
export function otherText(
  question: { multiSelect: boolean },
  choices: { value: string; label: string }[],
  values: string[],
  key: string,
  otherKey: string,
  note: string
): Record<string, string> {
  if (question.multiSelect || values.length < 2) {
    return { [otherKey]: note }
  }
  const label = choices.find((choice) => choice.value === values[0])!.label
  return { [key]: OTHER_CHOICE, [otherKey]: `${label}, ${note.trim()}` }
}
