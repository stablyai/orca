/** What a host takes of the tabs sent for one workspace: row by row, so one bad row costs only itself. */
import {
  assertOrcadMigrationDormantWorkspaceSessionReferences,
  parseOrcadMigrationDormantWorkspaceSession
} from '../../../../shared/orcad-migration/orcad-migration-dormant-session-validation'
import type { OrcadStayedTabNotTaken } from '../../../../shared/orcad-migration/orcad-stayed-tabs-import'
import { isPlainRecord } from '../../../../shared/validation/plain-record'
import { editorTabShowsFile } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { filterWorkspaceSessionTabs } from '../../../../shared/workspace-session/workspace-session-tab-filter'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { extractSessionOwnersForTransfer } from '../../../orca-profiles/project-transfer/profile-session-owner-transfer'
import {
  withoutDesktopFocus,
  withoutPtyBindings
} from '../../moving-wsl-projects/terminal-state/wsl-move-session-rewrite'
import { collectOrcadMigrationSessionEntityOwners } from '../destination/orcad-destination-workspace-session'
import { localProjectScope } from '../source/catalog/orcad-source-scope'
import { withoutLeftBehindSessionRows } from '../source/sessions/orcad-source-left-behind-session-rows'
import { withoutOrcadMigrationDrafts } from '../source/worktrees/orcad-source-draft-rename'

export type StayedTabsIntake = {
  session: WorkspaceSessionState
  notTaken: OrcadStayedTabNotTaken[]
}

export function takeStayedTabs(
  sent: unknown,
  worktreeId: string,
  host: WorkspaceSessionState
): StayedTabsIntake {
  const own = ownRows(parseOrcadMigrationDormantWorkspaceSession(sent), worktreeId)
  const claim = idClaims(host)
  const terminals = own.tabsByWorktree[worktreeId] ?? []
  const browsers = own.browserTabsByWorktree?.[worktreeId] ?? []
  const files = own.openFilesByWorktree?.[worktreeId] ?? []
  const isFreeTerminal = ({ id }: { id: string }): boolean => {
    const root = own.terminalLayoutsByTabId[id]?.root ?? null
    const leaves = collectLayoutLeafIdsInOrder(root).map((leafId) => `terminal-leaf:${leafId}`)
    return claim(worktreeId, [`terminal:${id}`]) && claim(id, leaves)
  }
  const keptTerminals = terminals.filter(isFreeTerminal)
  const keptBrowsers = browsers.filter(({ id }) => claim(worktreeId, [`browser:${id}`]))
  const badTerminals = idsLeftOut(terminals, keptTerminals)
  const badBrowsers = idsLeftOut(browsers, keptBrowsers)
  const showsKept = ({ contentType, entityId }: Tab): boolean =>
    (contentType === 'terminal' && !badTerminals.has(entityId)) ||
    (contentType === 'browser' && !badBrowsers.has(entityId)) ||
    (contentType === 'editor' &&
      files.some((file) => editorTabShowsFile(entityId, file, worktreeId)))
  const session = filterWorkspaceSessionTabs(
    {
      ...own,
      tabsByWorktree: { [worktreeId]: keptTerminals },
      browserTabsByWorktree: { [worktreeId]: keptBrowsers },
      terminalLayoutsByTabId: without(own.terminalLayoutsByTabId, badTerminals),
      browserPagesByWorkspace: without(own.browserPagesByWorkspace, badBrowsers)
    },
    (_owner, tab) => showsKept(tab) && claim(worktreeId, [`tab:${tab.id}`])
  )
  assertOrcadMigrationDormantWorkspaceSessionReferences({
    session,
    owns: (ownerKey) => ownerKey === worktreeId,
    repositoryIds: new Set()
  })
  const taken = new Set(itemsOf(session).map(({ key }) => key))
  return {
    session,
    notTaken: itemsOf(sent).flatMap(({ key, kind, id }): OrcadStayedTabNotTaken[] => {
      if (kind === 'text') {
        return [{ kind, id, reason: 'unsaved-text' }]
      }
      return taken.has(key)
        ? []
        : [{ kind, id, reason: kind === 'other' ? 'unsupported' : 'invalid' }]
    })
  }
}

/** Of `session` only the terminal and browser tabs left out earlier. */
export function onlyTabsHeldBack(
  session: WorkspaceSessionState,
  worktreeId: string,
  leftOut: readonly OrcadStayedTabNotTaken[]
): WorkspaceSessionState {
  const isHeldBack = (kind: string, id: string): boolean =>
    leftOut.some((tab) => tab.kind === kind && tab.id === id)
  const terminals = session.tabsByWorktree[worktreeId] ?? []
  const browsers = session.browserTabsByWorktree?.[worktreeId] ?? []
  return filterWorkspaceSessionTabs(
    {
      ...session,
      tabsByWorktree: { [worktreeId]: terminals.filter(({ id }) => isHeldBack('terminal', id)) },
      browserTabsByWorktree: {
        [worktreeId]: browsers.filter(({ id }) => isHeldBack('browser', id))
      },
      openFilesByWorktree: {},
      markdownFrontmatterVisible: {},
      activeFileIdByWorktree: {}
    },
    (_owner, { contentType, entityId }) => isHeldBack(contentType, entityId)
  )
}

/** The names of what is left out after `session` was taken too. */
export function stillLeftOut(
  leftOut: readonly OrcadStayedTabNotTaken[],
  session: WorkspaceSessionState
): OrcadStayedTabNotTaken[] {
  const taken = itemsOf(session)
  return leftOut.filter((tab) => !taken.some(({ kind, id }) => kind === tab.kind && id === tab.id))
}

/** The workspace's rows that may live on a host, as a move picks them, without anything running or typed. */
function ownRows(parsed: WorkspaceSessionState, worktreeId: string): WorkspaceSessionState {
  const scope = localProjectScope(getRepoIdFromWorktreeId(worktreeId))
  const movable = withoutLeftBehindSessionRows(parsed, scope, true, { leaveDrafts: true })
  const {
    localOnlyScrollbackByTabId: _scrollback,
    terminalSurfaceTombstonesByPaneKey: _closedPanes,
    terminalTopologyRevisionByRepoId: _revisions,
    lastVisitedAtByWorktreeId: _visits,
    ...own
  } = withoutOrcadMigrationDrafts(
    withoutDesktopFocus(
      withoutPtyBindings(
        extractSessionOwnersForTransfer(movable, {
          mapOwnerKey: (ownerKey) => (ownerKey === worktreeId ? ownerKey : null),
          mapWorktreeId: () => worktreeId
        })
      )
    )
  )
  return {
    ...own,
    activeWorktreeIdsOnShutdown: [],
    terminalLayoutsByTabId: Object.fromEntries(
      Object.entries(own.terminalLayoutsByTabId).map(([tabId, layout]) => {
        const { buffersByLeafId: _buffers, scrollbackRefsByLeafId: _refs, ...plain } = layout
        return [tabId, plain]
      })
    )
  }
}

/** Takes ids that nothing sent before and no other owner on the host has; all or none. */
function idClaims(host: WorkspaceSessionState): (owner: string, keys: string[]) => boolean {
  const hostOwners = collectOrcadMigrationSessionEntityOwners(host)
  const claimed = new Set<string>()
  return (owner, keys) => {
    if (keys.some((key) => claimed.has(key) || (hostOwners.get(key) ?? owner) !== owner)) {
      return false
    }
    keys.forEach((key) => claimed.add(key))
    return true
  }
}

/** A row that only repeats a kept id leaves that id in. */
function idsLeftOut(rows: readonly { id: string }[], kept: readonly { id: string }[]): Set<string> {
  const keptIds = new Set(kept.map(({ id }) => id))
  return new Set(rows.map(({ id }) => id).filter((id) => !keptIds.has(id)))
}

function without<T>(
  record: Record<string, T> | undefined,
  ids: ReadonlySet<string>
): Record<string, T> {
  return Object.fromEntries(Object.entries(record ?? {}).filter(([id]) => !ids.has(id)))
}

type SentItem = { key: string; kind: OrcadStayedTabNotTaken['kind']; id: string }

/** Every tab, file and text by name, from rows as sent: a row the schema drops must be named too. */
function itemsOf(session: unknown): SentItem[] {
  const items = new Map<string, SentItem>()
  const add = (owner: string, kind: SentItem['kind'], id: unknown): void => {
    const named = typeof id === 'string' ? id : ''
    const key = JSON.stringify([owner, kind, named])
    items.set(key, { key, kind, id: named })
  }
  const files = rowsOf(session, 'openFilesByWorktree')
  for (const [owner, row] of files) {
    add(owner, 'file', row.filePath)
    if (row.dirtyDraftContent !== undefined || row.strandedDrafts !== undefined) {
      add(owner, 'text', row.filePath)
    }
  }
  rowsOf(session, 'tabsByWorktree').forEach(([owner, row]) => add(owner, 'terminal', row.id))
  rowsOf(session, 'browserTabsByWorktree').forEach(([owner, row]) => add(owner, 'browser', row.id))
  for (const [owner, { id, entityId, contentType }] of rowsOf(session, 'unifiedTabs')) {
    if (contentType === 'terminal' || contentType === 'browser') {
      add(owner, contentType, entityId)
    } else if (contentType !== 'editor') {
      add(owner, 'other', id)
    } else {
      const shown = files.find(
        ([fileOwner, { filePath }]) =>
          fileOwner === owner &&
          typeof entityId === 'string' &&
          typeof filePath === 'string' &&
          editorTabShowsFile(entityId, { filePath }, owner)
      )
      add(owner, 'file', shown ? shown[1].filePath : entityId)
    }
  }
  return [...items.values()]
}

function rowsOf(session: unknown, field: string): [owner: string, Record<string, unknown>][] {
  const byOwner = isPlainRecord(session) ? session[field] : undefined
  return Object.entries(isPlainRecord(byOwner) ? byOwner : {}).flatMap(([owner, rows]) =>
    Array.isArray(rows)
      ? rows.map((row): [string, Record<string, unknown>] => [owner, isPlainRecord(row) ? row : {}])
      : []
  )
}
