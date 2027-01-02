import { translate, type Translate } from '../../i18n/mobile-i18n'
import { userOpenKey } from '../../query/user-open-intent'
import { formatEventTime } from '../../i18n/event-time-format'
import type {
  MobileGitHistoryBranchRange,
  MobileGitHistoryItem,
  MobileGitHistoryResult
} from './git-history-reply-schema'
import { refusedRpcMessageOrFallback } from '../../transport/rpc/rpc-refusal-message'
import { gitHistoryRead } from '../git/mobile-git-read-operations'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'

const MOBILE_GIT_HISTORY_PAGE_SIZE = 50

type MobileCommitRow = {
  id: string
  shortId: string
  subject: string
  author: string
  parentId: string | null
  timestamp: number | null
}

function toMobileCommitRow(item: MobileGitHistoryItem, t: Translate): MobileCommitRow {
  return {
    id: item.id,
    shortId: item.displayId ?? item.id.slice(0, 7),
    subject: item.subject || t('sourceControl.gitHistory.noCommitMessage', '(no commit message)'),
    author: item.author ?? '',
    parentId: item.parentIds[0] ?? null,
    timestamp: item.timestamp ?? null
  }
}

type MobileGitHistoryPageRequest = {
  // Null lists HEAD's whole history, as hosts without a base do.
  baseRef: string | null
  skip: number
}

/** The key a tap opening Commits (or a route pushed to it) notes, so the list's first read may start a stopped WSL distro. */
export const gitHistoryOpenKey = (worktreeId: string) => userOpenKey('git-history', worktreeId)

export async function fetchMobileGitHistory(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  page?: MobileGitHistoryPageRequest,
  /** A user act (opening the list, Refresh, Retry) may start a stopped WSL distro. */
  wakeWslDistro = false
): Promise<MobileGitHistoryResult> {
  const params = {
    worktree: `id:${worktreeId}`,
    limit: MOBILE_GIT_HISTORY_PAGE_SIZE,
    ...(page ? { skip: page.skip } : {}),
    ...(page?.baseRef ? { baseRef: page.baseRef, branchOnly: true } : {}),
    ...(wakeWslDistro ? { wakeWslDistro: true } : {})
  }
  // Transport rejection must escape as its original error object.
  const reply = await gitHistoryRead.request(client, params)
  try {
    return gitHistoryRead.interpret(reply)
  } catch (error) {
    throw new Error(
      refusedRpcMessageOrFallback(
        error,
        translate('sourceControl.gitHistory.loadFailed', 'Failed to load commit history')
      )
    )
  }
}

export type MobileGitHistoryPages = {
  items: MobileGitHistoryItem[]
  branch: MobileGitHistoryBranchRange | undefined
  headRevision: string | undefined
  hasMore: boolean
  // Older hosts ignore skip and would repeat page one.
  canPage: boolean
  // The host offset after the pages read so far; a HEAD that moved can repeat rows, so it is not items.length.
  nextSkip: number
}

export function appendMobileGitHistoryPage(
  previous: MobileGitHistoryPages | null,
  result: MobileGitHistoryResult
): MobileGitHistoryPages {
  const seen = new Set(previous?.items.map((item) => item.id))
  // HEAD can move between pages; drop repeats rather than show a commit twice.
  const fresh = result.items.filter((item) => !seen.has(item.id))
  const canPage = result.skip !== undefined
  return {
    items: previous ? [...previous.items, ...fresh] : result.items,
    branch: result.branch ?? previous?.branch,
    headRevision: result.currentRef?.revision,
    hasMore: canPage && result.hasMore === true,
    canPage,
    nextSkip: (result.skip ?? 0) + result.items.length
  }
}

function hasSamePushedCount(
  previous: MobileGitHistoryBranchRange | undefined,
  next: MobileGitHistoryBranchRange | undefined
): boolean {
  return !previous || !next || previous.ahead - previous.unpushed === next.ahead - next.unpushed
}

/** Reuse loaded rows while the history range and push status still match. */
export async function readNextMobileGitHistoryPage(
  pages: MobileGitHistoryPages,
  readPage: (skip: number) => Promise<MobileGitHistoryResult>,
  isCurrent: () => boolean
): Promise<MobileGitHistoryPages | null> {
  const result = await readPage(pages.nextSkip)
  if (!isCurrent()) {
    return null
  }
  const sameBase = pages.branch?.baseRef.revision === result.branch?.baseRef.revision
  const sameHead = pages.headRevision === result.currentRef?.revision
  const sameUnpushed =
    !pages.branch || !result.branch || pages.branch.unpushed === result.branch.unpushed
  if (sameBase && sameHead && sameUnpushed) {
    return appendMobileGitHistoryPage(pages, result)
  }
  const first = await readPage(0)
  if (!isCurrent()) {
    return null
  }
  if (sameHead) {
    return appendMobileGitHistoryPage(null, first)
  }
  const newCommitCount = first.items.findIndex((item) => item.id === pages.headRevision)
  const onlyAdvanced =
    sameBase &&
    first.currentRef?.revision === result.currentRef?.revision &&
    hasSamePushedCount(pages.branch, result.branch) &&
    hasSamePushedCount(pages.branch, first.branch) &&
    newCommitCount > 0 &&
    // A merge can add commits below the old HEAD, so the page must still repeat the last loaded rows.
    pages.items.slice(-newCommitCount).every((item, index) => item.id === result.items[index]?.id)
  if (!onlyAdvanced) {
    return appendMobileGitHistoryPage(null, first)
  }
  // Later pages start below the new commits and never return them.
  const newCommits = first.items.slice(0, newCommitCount)
  return appendMobileGitHistoryPage({ ...pages, items: [...newCommits, ...pages.items] }, result)
}

type MobileCommitListRow = MobileCommitRow & {
  insertions: number
  deletions: number
}

type MobileCommitsView =
  | {
      kind: 'branch'
      notPushed: MobileCommitListRow[]
      onOrigin: MobileCommitListRow[]
      notPushedCount: number
      onOriginCount: number
      baseRefName: string
      // git.rebaseFromBase needs a remote base; a local main has nothing to fetch from.
      canUpdateFromBase: boolean
      behind: number
      // The base marker belongs after the last page only.
      reachedBase: boolean
    }
  | { kind: 'flat'; rows: MobileCommitListRow[] }

function toMobileCommitListRow(item: MobileGitHistoryItem, t: Translate): MobileCommitListRow {
  return {
    ...toMobileCommitRow(item, t),
    insertions: item.statistics?.insertions ?? 0,
    deletions: item.statistics?.deletions ?? 0
  }
}

export function buildMobileCommitsView(
  pages: MobileGitHistoryPages,
  t: Translate
): MobileCommitsView {
  const { branch } = pages
  if (!branch) {
    return { kind: 'flat', rows: pages.items.map((item) => toMobileCommitListRow(item, t)) }
  }
  const notPushed: MobileCommitListRow[] = []
  const onOrigin: MobileCommitListRow[] = []
  for (const item of pages.items) {
    ;(item.pushed === true ? onOrigin : notPushed).push(toMobileCommitListRow(item, t))
  }
  return {
    kind: 'branch',
    notPushed,
    onOrigin,
    notPushedCount: branch.unpushed,
    onOriginCount: Math.max(0, branch.ahead - branch.unpushed),
    baseRefName: branch.baseRef.name,
    canUpdateFromBase: branch.baseRef.category === 'remote branches',
    behind: branch.behind,
    reachedBase: !pages.hasMore
  }
}

const CO_AUTHOR_TRAILER = /^co-authored-by:\s*(.+?)\s*(?:<[^>]*>)?\s*$/i

type MobileCommitDetail = {
  subject: string
  body: string
  author: string
  date: string
}

export function mobileCommitBody(item: MobileGitHistoryItem): string {
  const message = item.message ?? ''
  const trimmed = message.trimStart()
  // Older hosts may send a placeholder as the subject when the first line is blank.
  const source =
    item.subject && trimmed.split('\n', 1)[0]?.trimEnd() === item.subject ? trimmed : message
  const newline = source.indexOf('\n')
  return newline === -1 ? '' : source.slice(newline + 1)
}

export function buildMobileCommitDetail(
  item: MobileGitHistoryItem,
  t: Translate,
  intlLocale: string
): MobileCommitDetail {
  const lines = mobileCommitBody(item).split(/\r?\n/)
  const coAuthors: string[] = []
  const bodyLines = lines.filter((line) => {
    const coAuthor = CO_AUTHOR_TRAILER.exec(line)?.[1]
    if (coAuthor) {
      coAuthors.push(coAuthor)
    }
    return !coAuthor
  })
  const author = item.author ?? ''
  return {
    subject: item.subject || t('sourceControl.gitHistory.noCommitMessage', '(no commit message)'),
    body: bodyLines.join('\n').trim(),
    author:
      coAuthors.length > 0
        ? t('sourceControl.commitDetail.authorWithCoAuthors', '{{author}}, with {{coAuthors}}', {
            author,
            coAuthors: coAuthors.join(', ')
          })
        : author,
    date: item.timestamp == null ? '' : formatEventTime(item.timestamp, intlLocale)
  }
}

export type MobileCommitsListItem =
  | { kind: 'section'; key: string; title: string; push: boolean }
  | {
      kind: 'commit'
      key: string
      row: MobileCommitListRow
      // Null when the host could not say, as on hosts without branch-only pages.
      pushed: boolean | null
      lineAbove: boolean
      lineBelow: boolean
    }
  | {
      kind: 'base'
      key: string
      baseRefName: string
      canUpdateFromBase: boolean
      behind: number
      lineAbove: boolean
    }

function timelineItems(
  rows: MobileCommitListRow[],
  pushed: boolean | null,
  continuesBelow: boolean
): MobileCommitsListItem[] {
  return rows.map((row, index) => ({
    kind: 'commit',
    key: row.id,
    row,
    pushed,
    lineAbove: index > 0,
    lineBelow: index < rows.length - 1 || continuesBelow
  }))
}

export function buildMobileCommitsListItems(
  view: MobileCommitsView,
  t: Translate
): MobileCommitsListItem[] {
  if (view.kind === 'flat') {
    return timelineItems(view.rows, null, false)
  }
  const items: MobileCommitsListItem[] = []
  const showBase = view.reachedBase
  if (view.notPushed.length > 0) {
    items.push({
      kind: 'section',
      key: 'not-pushed',
      title: t('sourceControl.commits.notPushed', 'Not pushed {{count}}', {
        count: view.notPushedCount
      }),
      push: true
    })
    items.push(...timelineItems(view.notPushed, false, showBase && view.onOrigin.length === 0))
  }
  if (view.onOrigin.length > 0) {
    items.push({
      kind: 'section',
      key: 'on-origin',
      title: t('sourceControl.commits.onOrigin', 'On origin {{count}}', {
        count: view.onOriginCount
      }),
      push: false
    })
    items.push(...timelineItems(view.onOrigin, true, showBase))
  }
  if (showBase) {
    items.push({
      kind: 'base',
      key: 'base',
      baseRefName: view.baseRefName,
      canUpdateFromBase: view.canUpdateFromBase,
      behind: view.behind,
      lineAbove: items.length > 0
    })
  }
  return items
}
