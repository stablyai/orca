import type {
  ShortcutConnectResult,
  ShortcutConnectionStatus,
  ShortcutStoryPreviewResult
} from '../../shared/shortcut/shortcut-story-preview'
import { ShortcutApiError, shortcutGet } from './shortcut-api-request'
import {
  clearShortcutApiToken,
  hasShortcutApiToken,
  readShortcutApiToken,
  saveShortcutApiToken
} from './shortcut-api-token-store'
import {
  mapShortcutStory,
  type RawStory,
  storyWorkspaceSlug,
  type ShortcutStoryContext
} from './shortcut-story-mapping'

const DIRECTORY_TTL_MS = 10 * 60_000

type Directory = Pick<ShortcutStoryContext, 'memberNames' | 'states'>
let directoryCache: { token: string; at: number; value: Directory } | null = null

async function loadDirectory(token: string): Promise<Directory> {
  if (directoryCache?.token === token && Date.now() - directoryCache.at < DIRECTORY_TTL_MS) {
    return directoryCache.value
  }
  const [members, workflows] = await Promise.all([
    shortcutGet<{ id: string; profile?: { name?: string; mention_name?: string } }[]>(
      token,
      '/api/v3/members'
    ),
    shortcutGet<{ states?: { id: number; name: string; type: string }[] }[]>(
      token,
      '/api/v3/workflows'
    )
  ])
  const value: Directory = {
    memberNames: new Map(
      members.flatMap((member) => {
        const name = member.profile?.name || member.profile?.mention_name
        return name ? [[member.id, name] as const] : []
      })
    ),
    states: new Map(
      workflows.flatMap((workflow) =>
        (workflow.states ?? []).map((state) => [state.id, state] as const)
      )
    )
  }
  directoryCache = { token, at: Date.now(), value }
  return value
}

export async function getShortcutConnectionStatus(): Promise<ShortcutConnectionStatus> {
  return { connected: await hasShortcutApiToken() }
}

export async function connectShortcut(rawToken: string): Promise<ShortcutConnectResult> {
  const token = rawToken.trim()
  if (!token) {
    return { ok: false, error: 'invalid-token' }
  }
  try {
    await shortcutGet(token, '/api/v3/member')
  } catch (error) {
    return {
      ok: false,
      error: error instanceof ShortcutApiError && error.status === 401 ? 'invalid-token' : 'failed'
    }
  }
  await saveShortcutApiToken(token)
  directoryCache = null
  return { ok: true }
}

export async function disconnectShortcut(): Promise<void> {
  directoryCache = null
  await clearShortcutApiToken()
}

export async function getShortcutStoryPreview(args: {
  storyId: number
  workspaceSlug: string | null
}): Promise<ShortcutStoryPreviewResult> {
  let token: string | null
  try {
    token = await readShortcutApiToken()
  } catch {
    return { kind: 'auth-failed' }
  }
  if (!token) {
    return { kind: 'not-connected' }
  }
  try {
    const story = await shortcutGet<RawStory>(token, `/api/v3/stories/${args.storyId}`)
    // Story ids are only unique per workspace, so a link to another workspace must not show this one's story.
    if (args.workspaceSlug && storyWorkspaceSlug(story.app_url) !== args.workspaceSlug) {
      return { kind: 'other-workspace' }
    }
    const epicId = story.epic_id
    const [directory, epic] = await Promise.all([
      loadDirectory(token),
      epicId
        ? shortcutGet<{ name?: string }>(token, `/api/v3/epics/${epicId}`).catch(() => null)
        : null
    ])
    const mapped = mapShortcutStory(story, { ...directory, epicName: epic?.name ?? null })
    return mapped ? { kind: 'story', story: mapped } : { kind: 'failed' }
  } catch (error) {
    if (error instanceof ShortcutApiError) {
      if (error.status === 401) {
        return { kind: 'auth-failed' }
      }
      if (error.status === 404) {
        return { kind: 'not-found' }
      }
    }
    return { kind: 'failed' }
  }
}
