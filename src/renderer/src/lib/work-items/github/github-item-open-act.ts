import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'

/** A user's open of one GitHub item (click, Cmd+J, Back/Forward): only that item's dialog may wake for it (E9). */
export type GitHubItemOpenAct = Pick<GitHubWorkItem, 'repoId' | 'type' | 'number'> & {
  act: number
}

// Ids grow per session; the store's consumed id only moves forward, so an older act never wakes later.
let lastOpenAct = 0

export function nextGitHubItemOpenAct(
  item: Pick<GitHubWorkItem, 'repoId' | 'type' | 'number'>
): GitHubItemOpenAct {
  lastOpenAct += 1
  return { act: lastOpenAct, repoId: item.repoId, type: item.type, number: item.number }
}

/** A dialog still showing the previous item must leave a newer item's act for that item's dialog. */
export function isGitHubItemOpenActFor(
  openAct: GitHubItemOpenAct,
  item: Pick<GitHubWorkItem, 'repoId' | 'type' | 'number'>
): boolean {
  return (
    openAct.repoId === item.repoId && openAct.type === item.type && openAct.number === item.number
  )
}
