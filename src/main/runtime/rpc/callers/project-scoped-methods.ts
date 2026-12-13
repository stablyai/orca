// What a pairing held to some projects (`ProjectScope`) may call. Deny by default: anything unlisted
// is refused before parsing, whatever the method's permission or the pairing's other grants.
// Nothing here runs code, opens a shell or agent, drives a browser, or reads the host's settings,
// accounts or other workspaces: a shell or agent as this host's user can read every sibling
// project, so those stay refused until an enforceable sandbox exists. Each listed method is checked
// against the shared repos in project-scoped-call-admission.ts.

import {
  isProjectScopedMethod,
  PROJECT_SCOPED_METHOD_NAMES,
  type ProjectScopedMethodName
} from '../../../../shared/remote-runtime/pairing/project-scoped-method-names'

export type ProjectScopedRule =
  /** The caller's own connection or credential; names no project. */
  | { kind: 'connection' }
  /** `repo.list`: its handler keeps the answer to shared projects before snapshotting it. */
  | { kind: 'repo-list' }
  /** `repo` must name a shared project by id. */
  | { kind: 'repo' }
  /** `worktree.list`: rows kept to shared projects; a `repo`, when given, must be shared. */
  | { kind: 'worktree-list' }
  /** `worktree` must name a checkout of a shared project on this host; `paths` / `pathLists` fields are
   *  paths in it, used as spelled with no symlink on the way. A `pathLists` entry that is refused
   *  leaves its list, so one link among a folder's children never fails the batch. */
  | { kind: 'worktree'; paths?: readonly string[]; pathLists?: readonly string[] }
  /** A file read in a shared checkout: every path resolves (symlinks followed) inside it, runs on the
   *  symlink-free path with symlinks off, and is checked again after it runs. `exclusionLists` only
   *  hide results: their absolute paths are kept when inside the checkout and dropped otherwise.
   *  `rowPerPath` names the list whose answer is one row per path: a refused entry gets a refusal
   *  row in its place. */
  | {
      kind: 'read'
      paths?: readonly string[]
      pathLists?: readonly string[]
      exclusionLists?: readonly string[]
      rowPerPath?: string
    }
  /** A file write in a shared checkout: never into `.git` (which would let Git run code), never
   *  through a symlink, never the checkout itself, never a file this host runs (`orca.yaml`, `.orca`). */
  | { kind: 'write'; paths: readonly string[] }
  /** `runtime.clientEvents.subscribe`: a stream of only the shared projects' change notices. */
  | { kind: 'client-events' }
  /** Ends one of the caller's own subscriptions, named by an id this connection minted. */
  | { kind: 'own-subscription'; prefix: string }

const connection: ProjectScopedRule = { kind: 'connection' }
const worktree: ProjectScopedRule = { kind: 'worktree' }
const read = (...paths: string[]): ProjectScopedRule => ({ kind: 'read', paths })
const write = (...paths: string[]): ProjectScopedRule => ({ kind: 'write', paths })
const gitPaths = (...paths: string[]): ProjectScopedRule => ({ kind: 'worktree', paths })

const RULES: Readonly<Record<ProjectScopedMethodName, ProjectScopedRule>> = {
  'status.get': connection,
  'host.platform': connection,
  'runtime.clientCapabilities.update': connection,
  'pairing.registerDeviceKey': connection,
  'pairing.exchangeTicket': connection,
  'host.declareAccount': connection,

  'repo.list': { kind: 'repo-list' },
  'repo.show': { kind: 'repo' },
  'worktree.list': { kind: 'worktree-list' },
  'worktree.detectedList': { kind: 'repo' },
  'worktree.show': worktree,

  // Read-only Git: none runs hooks, and `.git` (config, hooks, fsmonitor) is never writable here.
  'git.status': worktree,
  'git.diff': gitPaths('filePath', 'oldPath'),
  'git.branchDiff': gitPaths('filePath', 'oldPath'),
  'git.commitDiff': gitPaths('filePath', 'oldPath'),
  'git.blame': gitPaths('filePath'),
  'git.history': worktree,
  'git.localBranches': worktree,
  'git.refs': worktree,
  'git.branchCompare': worktree,
  'git.commitCompare': worktree,
  'git.conflictOperation': worktree,
  'git.mutationInFlight': worktree,
  'git.checkIgnored': { kind: 'worktree', pathLists: ['paths'] },

  'files.readDir': read('relativePath'),
  'files.read': read('relativePath'),
  'files.readChunk': read('relativePath'),
  'files.readPreview': read('relativePath'),
  'files.stat': read('relativePath'),
  'files.pathsExist': { kind: 'read', pathLists: ['relativePaths'], rowPerPath: 'relativePaths' },
  'files.search': read(),
  'files.searchPaths': { kind: 'read', exclusionLists: ['excludePaths'] },
  'files.listAll': {
    kind: 'read',
    pathLists: ['candidatePaths'],
    exclusionLists: ['excludePaths']
  },
  'files.listMarkdownDocuments': read(),
  'files.watch': read(),
  'files.unwatch': { kind: 'own-subscription', prefix: 'files-watch-' },

  'files.write': write('relativePath'),
  'files.writeIfUnchanged': write('relativePath'),
  'files.createFile': write('relativePath'),
  'files.createDir': write('relativePath'),
  'files.createDirNoClobber': write('relativePath'),
  'files.delete': write('relativePath'),
  'files.rename': write('oldRelativePath', 'newRelativePath'),

  'runtime.clientEvents.subscribe': { kind: 'client-events' },
  'runtime.clientEvents.unsubscribe': {
    kind: 'own-subscription',
    prefix: 'runtime-client-events-'
  },
  // Only keeps a checkout from cleanup; its handler drops ids outside the shared projects.
  'workspaceCleanup.reportUnsavedEditors': connection
}

export function projectScopedMethodRule(methodName: string): ProjectScopedRule | null {
  return isProjectScopedMethod(methodName) ? RULES[methodName] : null
}

export { PROJECT_SCOPED_METHOD_NAMES }
