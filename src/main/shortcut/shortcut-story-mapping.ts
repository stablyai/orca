import type { ShortcutStoryPreview } from '../../shared/shortcut/shortcut-story-preview'

export type RawStory = {
  id: number
  epic_id?: number | null
  name?: string
  app_url?: string
  story_type?: string
  workflow_state_id?: number
  archived?: boolean
  blocked?: boolean
  owner_ids?: string[]
  labels?: { name?: string }[]
  estimate?: number | null
  tasks?: { complete?: boolean }[]
  pull_requests?: RawPullRequest[]
  branches?: { pull_requests?: RawPullRequest[] }[]
  comments?: { author_id?: string; text?: string | null; created_at?: string; deleted?: boolean }[]
}

type RawPullRequest = {
  title?: string
  url?: string
  number?: number
  closed?: boolean
  merged?: boolean
}

export type ShortcutStoryContext = {
  memberNames: ReadonlyMap<string, string>
  states: ReadonlyMap<number, { name: string; type: string }>
  epicName: string | null
}

const COMMENT_MAX_CHARS = 280

/** A card shows plain text, so a comment's markdown markers are dropped and its lines joined. */
function plainCommentText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
    .replace(/(\*\*|__|\*|`)/g, '')
    .replace(/\s*\n+\s*/g, ' ')
    .trim()
}

export function storyWorkspaceSlug(appUrl: string | undefined): string | null {
  try {
    return new URL(appUrl ?? '').pathname.split('/')[1]?.toLowerCase() || null
  } catch {
    return null
  }
}

function storyType(value: string | undefined): ShortcutStoryPreview['storyType'] {
  return value === 'bug' || value === 'chore' ? value : 'feature'
}

function stateCategory(type: string | undefined): ShortcutStoryPreview['stateCategory'] {
  if (type === 'done' || type === 'unstarted') {
    return type
  }
  return type === 'backlog' ? 'unstarted' : 'started'
}

function lastComment(story: RawStory, memberNames: ReadonlyMap<string, string>) {
  const comment = (story.comments ?? [])
    .filter((entry) => !entry.deleted && entry.text?.trim() && entry.created_at)
    .sort((a, b) => Date.parse(b.created_at!) - Date.parse(a.created_at!))[0]
  if (!comment) {
    return null
  }
  const text = plainCommentText(comment.text!)
  return {
    author: comment.author_id ? (memberNames.get(comment.author_id) ?? null) : null,
    text: text.length > COMMENT_MAX_CHARS ? `${text.slice(0, COMMENT_MAX_CHARS).trimEnd()}…` : text,
    createdAt: comment.created_at!
  }
}

export function mapShortcutStory(
  story: RawStory,
  context: ShortcutStoryContext
): ShortcutStoryPreview | null {
  const workspaceSlug = storyWorkspaceSlug(story.app_url)
  if (!story.app_url || !workspaceSlug || typeof story.id !== 'number') {
    return null
  }
  const state = story.workflow_state_id ? context.states.get(story.workflow_state_id) : undefined
  const tasks = story.tasks ?? []
  // Stories list linked PRs at the top level and under each branch; the same PR can be in both.
  const seenPullRequestUrls = new Set<string>()
  const pullRequests = [
    ...(story.pull_requests ?? []),
    ...(story.branches ?? []).flatMap((branch) => branch.pull_requests ?? [])
  ]
    .filter((pr) => {
      if (!pr.url || typeof pr.number !== 'number' || seenPullRequestUrls.has(pr.url)) {
        return false
      }
      seenPullRequestUrls.add(pr.url)
      return true
    })
    .map((pr) => ({
      title: pr.title ?? `#${pr.number}`,
      url: pr.url!,
      number: pr.number!,
      state: pr.merged ? ('merged' as const) : pr.closed ? ('closed' as const) : ('open' as const)
    }))
  return {
    id: story.id,
    title: story.name ?? '',
    url: story.app_url,
    workspaceSlug,
    storyType: storyType(story.story_type),
    stateName: state?.name ?? null,
    stateCategory: stateCategory(state?.type),
    archived: story.archived === true,
    blocked: story.blocked === true,
    owners: (story.owner_ids ?? []).flatMap((id) => context.memberNames.get(id) ?? []),
    epicName: context.epicName,
    labels: (story.labels ?? []).flatMap((label) => label.name ?? []),
    estimate: typeof story.estimate === 'number' ? story.estimate : null,
    tasks: { done: tasks.filter((task) => task.complete).length, total: tasks.length },
    pullRequests,
    lastComment: lastComment(story, context.memberNames)
  }
}
