/** Lowercase CLI output without paths, URLs and other names: a branch called `fix/authentication` is no reason. */
export function hostedReviewCreateErrorText(output: string): string {
  // Joining on one space also undoes glab's line wrapping, which can split "already exists".
  return output
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => !/[/"_-]/.test(word))
    .join(' ')
}
