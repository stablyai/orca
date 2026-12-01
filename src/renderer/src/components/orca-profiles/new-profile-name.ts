export function nextNewProfileName(
  existingNames: readonly string[],
  defaultName: string,
  numberedName: (number: number) => string
): string {
  const names = new Set(existingNames)
  if (!names.has(defaultName)) {
    return defaultName
  }
  let number = 2
  while (names.has(numberedName(number))) {
    number++
  }
  return numberedName(number)
}
