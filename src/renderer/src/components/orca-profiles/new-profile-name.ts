const NEW_PROFILE_NAME_PATTERN = /^New Profile(?: (\d+))?$/

/**
 * The switcher's "New profile" creates without asking for a name; a numbered default keeps those
 * profiles tellable apart until they are renamed, instead of every one reading "New Profile".
 */
export function nextNewProfileName(existingNames: readonly string[]): string {
  const highestTaken = existingNames.reduce((highest, name) => {
    const match = NEW_PROFILE_NAME_PATTERN.exec(name)
    if (!match) {
      return highest
    }
    return Math.max(highest, match[1] ? Number(match[1]) : 1)
  }, 0)
  const next = highestTaken + 1
  return next > 1 ? `New Profile ${next}` : 'New Profile'
}
