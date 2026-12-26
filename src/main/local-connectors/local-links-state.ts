// One `orca bot connectors` row's state from the problems of a local chat app's links.
type LinkProblem = { dead?: boolean; text?: string } | null

/** Connected unless every link is dead; what else is wrong joins `restrictions`. */
export function localLinksState(problems: LinkProblem[], offline: string, restrictions: string[]) {
  const texts = problems.flatMap((problem) => problem?.text ?? [])
  return problems.every((problem) => problem?.dead)
    ? { available: false, unavailableReason: texts.join(' ') || offline, restrictions }
    : { available: true, restrictions: [...restrictions, ...texts] }
}
