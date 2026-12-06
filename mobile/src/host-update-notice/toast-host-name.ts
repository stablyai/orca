// A toast is a line or two beside its action; a longer name is cut, never the action or the words after it.
const TOAST_NAME_MAX = 24

/** The computer's name as a toast says it: whole when short, cut with … when long (screens keep it whole). */
export function toastHostName(name: string): string {
  // By code point, so a cut never splits an emoji or a surrogate pair.
  const chars = Array.from(name)
  return chars.length > TOAST_NAME_MAX ? `${chars.slice(0, TOAST_NAME_MAX - 1).join('')}…` : name
}
