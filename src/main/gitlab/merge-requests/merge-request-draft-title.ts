const GITLAB_DRAFT_TITLE_PREFIX =
  /^\s*(?:(?:draft|wip)\s*:\s*|(?:draft|wip)\s+-\s+|\[(?:draft|wip)\]\s*|\((?:draft|wip)\)\s*)/i

export function stripGitLabDraftTitlePrefix(title: string): string | null {
  let readyTitle = title
  while (true) {
    const next = readyTitle.replace(GITLAB_DRAFT_TITLE_PREFIX, '')
    if (next === readyTitle) {
      break
    }
    readyTitle = next
  }
  return readyTitle === title ? null : readyTitle
}
