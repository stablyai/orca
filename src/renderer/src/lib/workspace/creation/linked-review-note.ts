/** The note a workspace gets from the PR or MR it is linked to, while the user has written none. */
export function linkedReviewNote(type: 'pr' | 'mr', number: number, title: string): string {
  return type === 'pr' ? `PR #${number} — ${title}` : `MR !${number} — ${title}`
}
