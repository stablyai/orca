import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'

type OpenedItem = Pick<GitHubWorkItem, 'repoId' | 'type' | 'number'>

// One slot: the latest open act. A remount or restore finds it already taken and reads passively.
let armed: string | null = null

const openKey = (item: OpenedItem): string => `${item.repoId}\0${item.type}\0${item.number}`

/** An opener's click, Cmd+J or back/forward: the dialog it opens may start a stopped WSL distro (E9). */
export function armGitHubItemOpenWake(item: OpenedItem): void {
  armed = openKey(item)
}

/** One-shot: true only for the first dialog pass after its own open act; any pass disarms it. */
export function takeGitHubItemOpenWake(item: OpenedItem): boolean {
  const opened = armed === openKey(item)
  armed = null
  return opened
}
