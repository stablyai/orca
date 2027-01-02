/** The one theme GitHub shows an image in, when its address ends with the matching fragment. */
export function markdownImageThemeOnly(src: string | undefined): 'dark' | 'light' | undefined {
  if (src?.endsWith('#gh-dark-mode-only')) {
    return 'dark'
  }
  return src?.endsWith('#gh-light-mode-only') ? 'light' : undefined
}
