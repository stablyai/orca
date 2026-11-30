export function nextNewProfileName(existingNames: readonly string[], defaultName: string): string {
  const prefix = `${defaultName} `
  const highestTaken = existingNames.reduce((highest, name) => {
    if (name === defaultName) {
      return Math.max(highest, 1)
    }
    const suffix = name.startsWith(prefix) ? name.slice(prefix.length) : ''
    return /^\d+$/.test(suffix) ? Math.max(highest, Number(suffix)) : highest
  }, 0)
  return highestTaken > 0 ? `${prefix}${highestTaken + 1}` : defaultName
}
