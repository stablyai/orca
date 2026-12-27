import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { START_PAGE_DRAFT_SCOPE_PREFIX } from '../../../../../shared/native-chat/input/drafts/draft-namespace'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { showsThreadListOnly } from '../../../../../shared/settings/unified-sidebar-view'
import { isPlainRecord } from '../../../../../shared/validation/plain-record'
import type { AppState } from '../../types'

/** What the form reports about a draft. */
export type StartPageDraft = {
  /** The task or, without one, the name; blank while nothing is typed. */
  text: string
  /** Null for a thread without a project. */
  repoId: string | null
  /** Set instead of a single project's row when the draft is aimed at a project group. */
  projectGroupId: string | null
  /** Opening data that brings the form back as it was left; the task itself is a saved chat draft. */
  resume: Record<string, unknown>
  /** What would start is a plain terminal, which is never told the task. */
  startsTerminal?: boolean
}

/** Ties a create to the draft it uses up: the page's chat draft and the task it was sent with. */
export type StartPageDraftLink = { scope: string; text: string }

/** One "What should we work on?" tab of the Unified sidebar, which stands in for the create dialog. */
export type StartPageState = {
  id: number
  /** Names the page across restarts, and its text among the chat drafts. */
  key: string
  /** When it was last opened: New brings back the latest draft. */
  openedAt: number
  /** The create dialog's own opening data. */
  data: Record<string, unknown>
  /** At most one page is shown; the others wait for New to bring them back. */
  shown: boolean
  returnTo: AppState['activeView']
  /** The tab group it opened in: it lies over that one, whichever group is focused later. */
  groupId: string | null
  /** Opened from the thread list: it takes the whole main area, not a tab in one group. */
  fullPage: boolean
  draft: StartPageDraft
  /** Counts openings, so pressing New on an open page can focus it again. */
  opened: number
  /** Kept from an earlier run: not mounted until it is opened. */
  resting?: true
}

export type SavedStartPage = Pick<StartPageState, 'key' | 'openedAt' | 'draft'>

export type StartPages = readonly StartPageState[]

export const NO_START_PAGES: StartPages = []
const NO_DRAFT: StartPageDraft = { text: '', repoId: null, projectGroupId: null, resume: {} }

let lastStartPageId = 0

export function startPageDraftScope(page: Pick<StartPageState, 'key'>): string {
  return `${START_PAGE_DRAFT_SCOPE_PREFIX}${page.key}`
}

type StartPageOpening = Pick<
  AppState,
  'activeView' | 'activeWorktreeId' | 'activeGroupIdByWorktree' | 'settings'
>

export function shownStartPage(pages: StartPages): StartPageState | undefined {
  return pages.find((page) => page.shown)
}

export function selectStartPageShown(state: Pick<AppState, 'activeView' | 'startPages'>): boolean {
  return state.activeView === 'terminal' && shownStartPage(state.startPages) !== undefined
}

/** What the open create form was given, in its dialog or on the start page; null when none is open. */
export function selectOpenCreateFormData(
  state: Pick<AppState, 'activeModal' | 'modalData' | 'activeView' | 'startPages'>
): Record<string, unknown> | null {
  if (state.activeModal === 'new-workspace-composer') {
    return state.modalData
  }
  return (selectStartPageShown(state) && shownStartPage(state.startPages)?.data) || null
}

function focusedGroupId(state: StartPageOpening): string | null {
  return (state.activeWorktreeId && state.activeGroupIdByWorktree[state.activeWorktreeId]) || null
}

function opensFullPage(state: StartPageOpening): boolean {
  return !isSecondaryAppWindow() && showsThreadListOnly(state.settings)
}

export function findStartPage(pages: StartPages, scope: string): StartPageState | undefined {
  return pages.find((page) => startPageDraftScope(page) === scope)
}

/** Going elsewhere keeps a page with something typed as a draft and drops an empty one. */
export function leaveStartPage(pages: StartPages): StartPages {
  const shown = shownStartPage(pages)
  return shown ? parkStartPage(pages, shown.id) : pages
}

/** `data` starts the page over from there once it is opened again. */
export function parkStartPage(
  pages: StartPages,
  id: number,
  data?: Record<string, unknown>
): StartPages {
  return updateStartPage(pages, id, (page) =>
    page.draft.text === ''
      ? null
      : {
          ...page,
          shown: false,
          ...(data ? { data, draft: { ...page.draft, resume: data }, resting: true } : {})
        }
  )
}

/** An opener that names nothing new: the open page already answers it. */
function isPlainOpening(page: StartPageState, data: Record<string, unknown>): boolean {
  return Object.entries(data).every(
    ([key, value]) =>
      key === 'telemetrySource' ||
      // Openers build targets anew each time, so compare what they hold.
      JSON.stringify(page.data[key]) === JSON.stringify(value)
  )
}

/** Openers with any other data ask for something of their own, so they start a new page. */
const NEW_BUTTON_KEYS: ReadonlySet<string> = new Set([
  'telemetrySource',
  'startsWorkspace',
  'initialRepoId',
  'initialProjectGroupId',
  'initialWorkspaceTarget',
  'lockProject'
])

function targetHostId({ initialWorkspaceTarget }: Record<string, unknown>): unknown {
  return isPlainRecord(initialWorkspaceTarget) ? initialWorkspaceTarget.hostId : undefined
}

/** The latest draft New brings back; a project's own New brings back only that project's. */
function findDraftToReopen(
  pages: StartPages,
  data: Record<string, unknown>,
  { pendingWorktreeCreations }: Pick<AppState, 'pendingWorktreeCreations'>
): StartPageState | undefined {
  if (
    Object.entries(data).some(([key, value]) => value !== undefined && !NEW_BUTTON_KEYS.has(key))
  ) {
    return undefined
  }
  const { initialRepoId: repoId, initialProjectGroupId: groupId } = data
  const hostId = targetHostId(data)
  // Its workspace is being made; should that fail, it is a draft again.
  const inCreation = new Set(
    Object.values(pendingWorktreeCreations).flatMap(({ status, request }) =>
      status === 'creating' && request.startPageDraft ? [request.startPageDraft.scope] : []
    )
  )
  return pages
    .filter(
      (page) =>
        page.draft.text !== '' &&
        !inCreation.has(startPageDraftScope(page)) &&
        (!groupId || page.draft.projectGroupId === groupId) &&
        (!repoId || (page.draft.projectGroupId === null && page.draft.repoId === repoId)) &&
        (!hostId || targetHostId(page.draft.resume) === hostId)
    )
    .toSorted((a, b) => Number(b.shown) - Number(a.shown) || b.openedAt - a.openedAt)[0]
}

export function openStartPage(
  pages: StartPages,
  data: Record<string, unknown>,
  state: StartPageOpening & Pick<AppState, 'pendingWorktreeCreations'>
): StartPages {
  const { activeView } = state
  const shown = shownStartPage(pages)
  const returnTo = shown && activeView === 'terminal' ? shown.returnTo : activeView
  if (shown && isPlainOpening(shown, data)) {
    return pages.map((page) =>
      page === shown ? { ...page, returnTo, opened: page.opened + 1 } : page
    )
  }
  const draft = findDraftToReopen(pages, data, state)
  if (draft) {
    return showStartPage(pages, draft.id, state)
  }
  const id = ++lastStartPageId
  return [
    ...leaveStartPage(pages),
    {
      id,
      key: createNonSecureContextUuid(),
      openedAt: Date.now(),
      data,
      shown: true,
      returnTo,
      groupId: focusedGroupId(state),
      fullPage: opensFullPage(state),
      draft: NO_DRAFT,
      opened: 1
    }
  ]
}

export function showStartPage(pages: StartPages, id: number, state: StartPageOpening): StartPages {
  const { activeView } = state
  const others = shownStartPage(pages)?.id === id ? pages : leaveStartPage(pages)
  return others.map((page) => {
    if (page.id !== id) {
      return page
    }
    const { resting: _resting, ...awake } = page
    return {
      ...awake,
      shown: true,
      openedAt: Date.now(),
      returnTo: page.shown && activeView === 'terminal' ? page.returnTo : activeView,
      groupId: page.shown ? page.groupId : focusedGroupId(state),
      fullPage: page.shown ? page.fullPage : opensFullPage(state),
      opened: page.opened + 1
    }
  })
}

export function restoreStartPages(pages: StartPages, saved: readonly SavedStartPage[]): StartPages {
  const known = new Set(pages.map(({ key }) => key))
  const restored = saved
    .filter(({ key }) => !known.has(key))
    .map(({ key, openedAt, draft }): StartPageState => ({
      id: ++lastStartPageId,
      key,
      openedAt,
      data: draft.resume,
      shown: false,
      returnTo: 'terminal',
      groupId: null,
      fullPage: false,
      draft,
      opened: 0,
      resting: true
    }))
  return restored.length > 0 ? [...restored, ...pages] : pages
}

export function updateStartPage(
  pages: StartPages,
  id: number,
  update: (page: StartPageState) => StartPageState | null
): StartPages {
  const page = pages.find((candidate) => candidate.id === id)
  const next = page && update(page)
  if (!page || next === page) {
    return pages
  }
  if (next) {
    return pages.map((candidate) => (candidate === page ? next : candidate))
  }
  return pages.length > 1 ? pages.filter((candidate) => candidate !== page) : NO_START_PAGES
}
