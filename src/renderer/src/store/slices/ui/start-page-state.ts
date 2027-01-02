import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { START_PAGE_DRAFT_SCOPE_PREFIX } from '#shared/native-chat/input/drafts/draft-namespace'
import { isPlainRecord } from '#shared/validation/plain-record'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import type { AppState } from '../../types'
import { selectOpenPluginPage } from '@/store/open-plugin-page'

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
export type StartPageDraftLink = NativeChatComposerDraft & { scope: string }

/** One "What should we work on?" page of the Unified sidebar, which stands in for the create dialog. */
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
  /** The plugin page to go back to when `returnTo` is the Plugins view; its list without one. */
  returnToPluginPage?: string
  /** The tab group it opened from: a new tab there comes to the front over the page. */
  groupId: string | null
  draft: StartPageDraft
  /** Counts openings, so pressing New on an open page can focus it again. */
  opened: number
  /** A project header opened this page. Refocusing it does not change the chip row. */
  projectStart?: boolean
  /** Unmounted until reopened, from `data`. */
  resting?: true
  /** What was sent from it is still on its way, so New and Back leave it alone. */
  handingOver?: boolean
  terminalDelivery?: symbol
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
  | 'activeView'
  | 'activeWorktreeId'
  | 'activeGroupIdByWorktree'
  | 'worktreeNavHistory'
  | 'worktreeNavHistoryIndex'
>

const shownByPages = new WeakMap<StartPages, StartPageState | null>()

export function shownStartPage(pages: StartPages): StartPageState | undefined {
  let shown = shownByPages.get(pages)
  if (shown === undefined) {
    shown = pages.find((page) => page.shown) ?? null
    shownByPages.set(pages, shown)
  }
  return shown ?? undefined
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

/** Where leaving goes: a page opened over another start page keeps that one's opener. */
function startPageOpener(
  shown: StartPageState | undefined,
  state: StartPageOpening
): Pick<StartPageState, 'returnTo' | 'returnToPluginPage'> {
  return shown && state.activeView === 'terminal'
    ? { returnTo: shown.returnTo, returnToPluginPage: shown.returnToPluginPage }
    : {
        returnTo: state.activeView,
        returnToPluginPage: selectOpenPluginPage(state)?.tabKey
      }
}

function focusedGroupId(state: StartPageOpening): string | null {
  return (state.activeWorktreeId && state.activeGroupIdByWorktree[state.activeWorktreeId]) || null
}

export function findStartPage(pages: StartPages, scope: string): StartPageState | undefined {
  return pages.find((page) => startPageDraftScope(page) === scope)
}

/** Neither a draft nor somewhere to go back to until what it sent, or the workspace it asked for, failed. */
export function isStartPageHandingOver(
  page: StartPageState,
  pendingWorktreeCreations: AppState['pendingWorktreeCreations']
): boolean {
  const scope = startPageDraftScope(page)
  return (
    page.terminalDelivery !== undefined ||
    page.handingOver === true ||
    Object.values(pendingWorktreeCreations).some(
      ({ status, request }) => status === 'creating' && request.startPageDraft?.scope === scope
    )
  )
}

export function markStartPageHandingOver(
  pages: StartPages,
  id: number,
  handingOver: boolean
): StartPages {
  const page = pages.find((candidate) => candidate.id === id)
  if (!page || (page.handingOver ?? false) === handingOver) {
    return pages
  }
  return updateStartPage(pages, id, (current) => ({ ...current, handingOver }))
}

/** Empty pages only need their opening data for Back/Forward. */
export function leaveStartPage(pages: StartPages): StartPages {
  const shown = shownStartPage(pages)
  if (!shown) {
    return pages
  }
  return updateStartPage(pages, shown.id, (page) => ({
    ...page,
    shown: false,
    ...(page.draft.text === '' && !page.handingOver ? { resting: true } : {})
  }))
}

/** Unmounts a page that is not shown; opened again, its form comes back from its draft. */
export function restStartPage(pages: StartPages, id: number): StartPages {
  const page = pages.find((candidate) => candidate.id === id)
  if (!page || page.shown || page.resting) {
    return pages
  }
  return updateStartPage(pages, id, (current) => ({
    ...current,
    ...(current.draft.text === '' ? {} : { data: current.draft.resume }),
    resting: true
  }))
}

/** The page that was left last and is still mounted. */
export function warmStartPageId(pages: StartPages): number | undefined {
  return pages
    .filter(({ shown, resting }) => !shown && !resting)
    .reduce<StartPageState | undefined>(
      (last, page) => (last && last.openedAt >= page.openedAt ? last : page),
      undefined
    )?.id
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
          ...(data
            ? {
                data,
                draft: { ...page.draft, resume: data },
                resting: true,
                // Its form goes, and with it the one that would take the mark off.
                handingOver: false
              }
            : {})
        }
  )
}

/** An opener that names nothing new: the open page already answers it. */
function isPlainOpening(page: StartPageState, data: Record<string, unknown>): boolean {
  const { draft } = currentStartPage(page)
  const { resumed } = draft.resume
  const target =
    draft === NO_DRAFT
      ? page.data
      : {
          ...page.data,
          ...draft.resume,
          startInChat: isPlainRecord(resumed) && resumed.projectless === true && !resumed.contact,
          initialRepoId: draft.repoId ?? undefined,
          initialProjectGroupId: draft.projectGroupId ?? undefined,
          initialWorkspaceTarget: draft.repoId ? draft.resume.initialWorkspaceTarget : undefined
        }
  return Object.entries(data).every(
    ([key, value]) =>
      key === 'telemetrySource' ||
      key === 'reopenAnyDraft' ||
      // Openers build targets anew each time, so compare what they hold.
      JSON.stringify(target[key]) === JSON.stringify(value)
  )
}

/** Openers with any other data ask for something of their own, so they start a new page. */
const NEW_BUTTON_KEYS: ReadonlySet<string> = new Set([
  'telemetrySource',
  'startsWorkspace',
  'reopenAnyDraft',
  'initialRepoId',
  'initialProjectGroupId',
  'initialWorkspaceTarget',
  'lockProject'
])

function targetHostId({ initialWorkspaceTarget }: Record<string, unknown>): unknown {
  return isPlainRecord(initialWorkspaceTarget) ? initialWorkspaceTarget.hostId : undefined
}

/** Whether a saved draft is currently aimed at creating a new workspace rather than a thread or bot chat. */
function isDraftForNewWorkspace(page: StartPageState): boolean {
  const { resume } = page.draft
  const resumed = isPlainRecord(resume.resumed) ? resume.resumed : null
  if (resumed?.contact || resumed?.projectless === true) {
    return false
  }
  if (page.draft.projectGroupId !== null) {
    return true
  }
  const places = resumed && isPlainRecord(resumed.places) ? resumed.places : null
  if (places && page.draft.repoId) {
    const hostId = targetHostId(resume) ?? 'local'
    const projectKey = `${String(hostId)} ${page.draft.repoId}`
    if (projectKey in places) {
      return places[projectKey] === null
    }
  }
  return resume.startsWorkspace === true || page.data.startsWorkspace === true
}

const isNewButton = (data: Record<string, unknown>): boolean =>
  Object.entries(data).every(([key, value]) => value === undefined || NEW_BUTTON_KEYS.has(key))

/** The latest draft New brings back; a project's own New brings back only that project's. */
function findDraftToReopen(
  pages: StartPages,
  data: Record<string, unknown>,
  { pendingWorktreeCreations }: Pick<AppState, 'pendingWorktreeCreations'>
): StartPageState | undefined {
  if (!isNewButton(data)) {
    return undefined
  }
  const { initialRepoId: repoId, initialProjectGroupId: groupId } = data
  const wantsNewWorkspace = data.startsWorkspace === true && data.reopenAnyDraft !== true
  const hostId = targetHostId(data)
  // A popped-out workspace's New names its project for a fresh page only; a project window stays in its own.
  const anyPlace = data.reopenAnyDraft === true && data.lockProject !== true
  return pages
    .map(currentStartPage)
    .filter(
      (page) =>
        page.draft.text !== '' &&
        !isStartPageHandingOver(page, pendingWorktreeCreations) &&
        (!wantsNewWorkspace || isDraftForNewWorkspace(page)) &&
        (anyPlace ||
          ((!groupId || page.draft.projectGroupId === groupId) &&
            (!repoId || (page.draft.projectGroupId === null && page.draft.repoId === repoId)) &&
            (!hostId || targetHostId(page.draft.resume) === hostId)))
    )
    .toSorted((a, b) => Number(b.shown) - Number(a.shown) || b.openedAt - a.openedAt)[0]
}

function isSidebarProjectStart(data: Record<string, unknown>): boolean {
  if (
    data.telemetrySource !== 'sidebar' ||
    data.reopenAnyDraft ||
    data.resumed ||
    data.reopened === true
  ) {
    return false
  }
  return data.initialRepoId
    ? data.startsWorkspace === true || isNewButton(data)
    : data.startsWorkspace === undefined && Boolean(data.initialProjectGroupId)
}

export function openStartPage(
  pages: StartPages,
  data: Record<string, unknown>,
  state: StartPageOpening & Pick<AppState, 'pendingWorktreeCreations'>
): StartPages {
  const shown = shownStartPage(pages)
  const opener = startPageOpener(shown, state)
  if (
    shown &&
    !isStartPageHandingOver(shown, state.pendingWorktreeCreations) &&
    isPlainOpening(shown, data)
  ) {
    return pages.map((page) =>
      page === shown
        ? {
            ...currentStartPage(page),
            ...opener,
            projectStart: isSidebarProjectStart(data),
            opened: page.opened + 1
          }
        : page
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
      ...opener,
      groupId: focusedGroupId(state),
      draft: NO_DRAFT,
      projectStart: isSidebarProjectStart(data),
      opened: 1
    }
  ]
}

export function showStartPage(pages: StartPages, id: number, state: StartPageOpening): StartPages {
  const currentShown = shownStartPage(pages)
  const others = currentShown?.id === id ? pages : leaveStartPage(pages)
  const opener = startPageOpener(currentShown, state)
  const groupId = currentShown ? currentShown.groupId : focusedGroupId(state)
  return others.map((page) => {
    if (page.id !== id) {
      return page
    }
    const { resting: _resting, ...awake } = currentStartPage(page)
    return {
      ...awake,
      projectStart: awake.projectStart && awake.draft.text === '',
      shown: true,
      openedAt: Date.now(),
      ...opener,
      groupId,
      opened: page.opened + 1
    }
  })
}

export function restoreStartPages(
  pages: StartPages,
  saved: readonly SavedStartPage[],
  deliveries?: ReadonlyMap<string, symbol>
): StartPages {
  const known = new Set(pages.map(({ key }) => key))
  const restored = saved
    .filter(({ key }) => !known.has(key))
    .map(({ key, openedAt, draft }): StartPageState => ({
      id: ++lastStartPageId,
      key,
      openedAt,
      terminalDelivery: deliveries?.get(startPageDraftScope({ key })),
      data: draft.resume,
      shown: false,
      returnTo: 'terminal',
      groupId: null,
      draft,
      opened: 0,
      resting: true
    }))
  return restored.length > 0 ? [...restored, ...pages] : pages
}

// Editors publish to persistence directly. Navigation snapshots the draft when replacing a page.
const edits = new WeakMap<StartPageState, StartPageState>()
const draftListeners = new Set<(page: StartPageState) => void>()
const pagesById = new WeakMap<StartPages, Map<number, StartPageState>>()

export function currentStartPage(page: StartPageState): StartPageState {
  return edits.get(page) ?? page
}

export function subscribeStartPageDrafts(listener: (page: StartPageState) => void) {
  draftListeners.add(listener)
  return () => draftListeners.delete(listener)
}

export function reportStartPageDraft(pages: StartPages, id: number, draft: StartPageDraft) {
  let index = pagesById.get(pages)
  if (!index) {
    index = new Map(pages.map((page) => [page.id, page]))
    pagesById.set(pages, index)
  }
  const page = index.get(id)
  if (!page || currentStartPage(page).draft === draft) {
    return
  }
  const next = { ...page, draft }
  edits.set(page, next)
  for (const listener of draftListeners) {
    listener(next)
  }
}

export function updateStartPage(
  pages: StartPages,
  id: number,
  update: (page: StartPageState) => StartPageState | null
): StartPages {
  const index = pages.findIndex((candidate) => candidate.id === id)
  const page = pages[index]
  const next = page && update(currentStartPage(page))
  if (!page || next === page) {
    return pages
  }
  if (next) {
    const result = pages.slice()
    result[index] = next
    if (next.shown) {
      shownByPages.set(result, next)
    }
    return result
  }
  return pages.length > 1 ? pages.filter((candidate) => candidate !== page) : NO_START_PAGES
}
