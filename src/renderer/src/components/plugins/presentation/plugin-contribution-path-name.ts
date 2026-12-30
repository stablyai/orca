/** "recipes/ubuntu-dev.json" → "Ubuntu dev"; manifests name these files by path only. */
export function nameFromContributionPath(path: string): string {
  const file = path.split('/').pop() ?? path
  const words = file
    .replace(/\.json$/i, '')
    .replace(/[-_.]+/g, ' ')
    .trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : path
}
