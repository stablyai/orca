import type { RuntimeFileCommandHost } from './file-command-host'
import {
  LazyRuntimeFileAccess,
  LazyRuntimeFileMutations,
  LazyRuntimeFileReads,
  LazyRuntimeFileSearch
} from './lazy-runtime-file-commands'
import {
  LazyRuntimeStagedFileSaves,
  LazyRuntimeTerminalArtifacts,
  LazyRuntimeTerminalPathResolver
} from './lazy-runtime-file-transfer-commands'
import { LazyRuntimeFileWatches } from './watch/lazy-runtime-file-watches'

/** Every file command this host serves, each loaded when first called. */
export class RuntimeFileCommands {
  readonly search: LazyRuntimeFileSearch
  readonly terminalArtifacts: LazyRuntimeTerminalArtifacts
  readonly access: LazyRuntimeFileAccess
  readonly reads: LazyRuntimeFileReads
  readonly mutations: LazyRuntimeFileMutations
  readonly stagedSaves: LazyRuntimeStagedFileSaves
  readonly watches: LazyRuntimeFileWatches
  readonly terminalPaths: LazyRuntimeTerminalPathResolver

  constructor(host: RuntimeFileCommandHost) {
    this.search = new LazyRuntimeFileSearch(host)
    this.terminalArtifacts = new LazyRuntimeTerminalArtifacts(host)
    this.access = new LazyRuntimeFileAccess(host)
    this.reads = new LazyRuntimeFileReads(host)
    this.mutations = new LazyRuntimeFileMutations(host)
    this.stagedSaves = new LazyRuntimeStagedFileSaves(host)
    this.watches = new LazyRuntimeFileWatches(host)
    this.terminalPaths = new LazyRuntimeTerminalPathResolver(host, this.terminalArtifacts)
  }
}
