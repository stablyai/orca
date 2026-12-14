const oneLine = (text: string | null | undefined) => text?.replace(/\s+/g, ' ').trim() ?? ''

/** The project to name beside a workspace; null when the workspace's name already is the project. */
export function workspaceProjectName(
  workspaceName: string,
  repo: string | null | undefined
): string | null {
  const project = oneLine(repo)
  // Why: a folder workspace without its own name shows its project's name (as desktop compares).
  return project && project.toLowerCase() !== oneLine(workspaceName).toLowerCase() ? project : null
}

/** The line under a workspace title: its project, then its branch where that adds to the title. */
export function workspacePlaceLine(
  name: string,
  branch: string | null,
  repo: string | null
): string | null {
  // Why: the default branch prefix makes a name-derived branch `user/<name>`, which still repeats the title.
  const ownBranch = branch && branch !== name && !branch.endsWith(`/${name}`) ? branch : null
  return [workspaceProjectName(name, repo), ownBranch].filter(Boolean).join(' · ') || branch
}
