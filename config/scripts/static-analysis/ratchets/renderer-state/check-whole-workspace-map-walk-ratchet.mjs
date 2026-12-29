import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  countPerFile,
  readTrackedSourcesMatching,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import {
  isScannedFile,
  stripCommentsAndQuotedStrings
} from './check-workspace-record-read-ratchet.mjs'

// Ratchet renderer walks over every workspace's tabs downward: while the owner views a teammate's
// workspace its tabs sit in these maps under a person key, and a walk would act on or publish
// them as the owner's own. Keyed reads (`map[worktreeId]`) are fine.

const BASELINE_PATH = 'config/whole-workspace-map-walk-baseline.txt'
const SCAN_ROOTS = ['src/renderer/src/']
const WORKSPACE_MAPS = [
  'tabsByWorktree',
  'unifiedTabsByWorktree',
  'groupsByWorktree',
  'layoutByWorktree',
  'browserTabsByWorktree',
  'openFilesByWorktree',
  'activeTabIdByWorktree',
  'activeGroupIdByWorktree',
  'activeTabTypeByWorktree',
  // Keyed by tab, but a view's terminal tabs sit in them too.
  'ptyIdsByTabId',
  'terminalLayoutsByTabId',
  'pendingReconnectPtyIdByTabId'
]
// `Object.values(state.tabsByWorktree)`, `Object.keys(s?.groupsByWorktree ?? {})`,
// `Object.values(get().unifiedTabsByWorktree)`, `Object.values(useAppStore.getState().ptyIdsByTabId)`.
const WALK = new RegExp(
  String.raw`Object\.(?:keys|values|entries)\(\s*(?:[\w$]+(?:\(\))?\??\.)*(?:${WORKSPACE_MAPS.join('|')})\b`,
  'g'
)

export function countWholeWorkspaceMapWalks(text) {
  return [...stripCommentsAndQuotedStrings(text).matchAll(WALK)].length
}

export function collectWholeWorkspaceMapWalks(root = process.cwd()) {
  return countPerFile(
    readTrackedSourcesMatching(root, SCAN_ROOTS, WORKSPACE_MAPS, isScannedFile),
    countWholeWorkspaceMapWalks
  )
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(
    {
      name: 'whole-workspace-map-walk',
      baselinePath: BASELINE_PATH,
      unit: 'walk(s) over every workspace',
      header: [
        '# Renderer Object.keys/values/entries over a per-workspace tab map, per file.',
        '# This is a RATCHET: counts may only go DOWN. A viewed teammate workspace lives in these maps too.',
        '# *ByWorktree: walk ownWorkspaceEntries/Values/Keys. *ByTabId: those skip nothing there; read by',
        "# the id of each tab in this window's own workspaces.",
        '# Prune after a fix: pnpm check:whole-workspace-map-walk-ratchet --prune'
      ],
      collect: collectWholeWorkspaceMapWalks,
      fix: [
        'A *ByWorktree map: walk it through src/renderer/src/lib/workspace/ownership/own-workspace-entries.ts,',
        "which skips a teammate's viewed workspace. A *ByTabId map: those helpers skip nothing there, because",
        'its keys do not name a workspace; go through the tabs of ownWorkspaceEntries(tabsByWorktree) and read',
        "it by tab id. A walk that must see every entry needs a baseline row; it must skip the teammate's tabs",
        'itself unless it is meant to include them (collectTerminalProviderSnapshotPtyIds skips them).'
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
