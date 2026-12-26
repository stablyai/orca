import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { START_PAGE_DRAFT_SCOPE_PREFIX } from '../../../../../shared/native-chat/input/drafts/draft-namespace'
import type { AppState } from '../../types'

/** What the form reports about a draft, for its sidebar row. */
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
  /** When it was first opened, which is the order of the Draft rows. */
  createdAt: number
  /** The create dialog's own opening data. */
  data: Record<string, unknown>
  /** At most one page is shown; the others wait as Draft rows in the sidebar. */
  shown: boolean
  returnTo: AppState['activeView']
  /** The tab group it opened in: it lies over that one, whichever group is focused later. */
  groupId: string | null
  draft: StartPageDraft
  /** Counts openings, so pressing New on an open page can focus it again. */
  opened: number
  /** It has a Draft row, which stays in place while the page is open. */
  listed?: true
  /** Thrown away, but still mounted while the toast offers Undo. */
  discarded?: true
  /** Kept from an earlier run: only a Draft row until it is opened. */
  resting?: true
}

export type SavedStartPage = Pick<StartPageState, 'key' | 'createdAt' | 'draft'>

export type StartPages = readonly StartPageState[]

export const NO_START_PAGES: StartPages = []
const NO_DRAFT: StartPageDraft = { text: '', repoId: null, projectGroupId: null, resume: {} }

let lastStartPageId = 0

export function startPageDraftScope(page: Pick<StartPageState, 'key'>): string {
  return `${START_PAGE_DRAFT_SCOPE_PREFIX}${page.key}`
}

type StartPageOpening = Pick<
  AppState,
  'activeView' | 'activeWorktreeId' | 'activeGroupIdByWorktree'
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

export function hasDraftRow(page: StartPageState): boolean {
  return page.listed === true && !page.discarded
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
          listed: true,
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

export function openStartPage(
  pages: StartPages,
  data: Record<string, unknown>,
  state: StartPageOpening
): StartPages {
  const { activeView } = state
  const shown = shownStartPage(pages)
  const returnTo = shown && activeView === 'terminal' ? shown.returnTo : activeView
  if (shown && isPlainOpening(shown, data)) {
    return pages.map((page) =>
      page === shown ? { ...page, returnTo, opened: page.opened + 1 } : page
    )
  }
  const id = ++lastStartPageId
  return [
    ...leaveStartPage(pages),
    {
      id,
      key: createNonSecureContextUuid(),
      createdAt: Date.now(),
      data,
      shown: true,
      returnTo,
      groupId: focusedGroupId(state),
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
      returnTo: page.shown && activeView === 'terminal' ? page.returnTo : activeView,
      groupId: page.shown ? page.groupId : focusedGroupId(state),
      opened: page.opened + 1
    }
  })
}

export function restoreStartPages(pages: StartPages, saved: readonly SavedStartPage[]): StartPages {
  const known = new Set(pages.map(({ key }) => key))
  const restored = saved
    .filter(({ key }) => !known.has(key))
    .map(({ key, createdAt, draft }): StartPageState => ({
      id: ++lastStartPageId,
      key,
      createdAt,
      data: draft.resume,
      shown: false,
      returnTo: 'terminal',
      groupId: null,
      draft,
      opened: 0,
      listed: true,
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
