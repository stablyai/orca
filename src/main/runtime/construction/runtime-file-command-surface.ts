import type {
  RuntimeFileAccessSurface,
  RuntimeFileMutationsSurface,
  RuntimeFileReadsSurface,
  RuntimeFileSearchSurface
} from '../files/lazy-runtime-file-commands'
import type {
  RuntimeStagedFileSavesSurface,
  RuntimeTerminalArtifactsSurface,
  RuntimeTerminalPathResolverSurface
} from '../files/lazy-runtime-file-transfer-commands'
import type { RuntimeFileCommands } from '../files/runtime-file-commands'
import type { RuntimeFileWatchesSurface } from '../files/watch/lazy-runtime-file-watches'

export type RuntimeFileCommandSurface = RuntimeFileSearchSurface &
  RuntimeFileAccessSurface &
  RuntimeFileReadsSurface &
  Pick<RuntimeTerminalPathResolverSurface, 'resolveTerminalPath'> &
  Pick<
    RuntimeTerminalArtifactsSurface,
    | 'readTerminalArtifactFile'
    | 'readTerminalArtifactPreview'
    | 'statTerminalArtifact'
    | 'readTerminalArtifactChunk'
    | 'writeTerminalArtifactFile'
    | 'revokeTerminalFileGrantsForClient'
  > &
  Pick<RuntimeFileWatchesSurface, 'readFileExplorerDir' | 'watchFileExplorer'> &
  RuntimeFileMutationsSurface & { readonly stagedFileSaves: RuntimeStagedFileSavesSurface }

export function installRuntimeFileCommandSurface(
  target: RuntimeFileCommandSurface,
  files: RuntimeFileCommands
): void {
  const { search, terminalArtifacts, access, reads, mutations, watches, terminalPaths } = files
  Object.assign(target, {
    listMobileFiles: search.listMobileFiles.bind(search),
    searchMobileFilePaths: search.searchMobileFilePaths.bind(search),
    searchQuickOpenFilePaths: search.searchQuickOpenFilePaths.bind(search),
    openMobileFile: access.openMobileFile.bind(access),
    openHostFile: access.openHostFile.bind(access),
    openMobileDiff: access.openMobileDiff.bind(access),
    readMobileFile: reads.readMobileFile.bind(reads),
    resolveTerminalPath: terminalPaths.resolveTerminalPath.bind(terminalPaths),
    readTerminalArtifactFile: terminalArtifacts.readTerminalArtifactFile.bind(terminalArtifacts),
    readTerminalArtifactPreview:
      terminalArtifacts.readTerminalArtifactPreview.bind(terminalArtifacts),
    statTerminalArtifact: terminalArtifacts.statTerminalArtifact.bind(terminalArtifacts),
    readTerminalArtifactChunk: terminalArtifacts.readTerminalArtifactChunk.bind(terminalArtifacts),
    writeTerminalArtifactFile: terminalArtifacts.writeTerminalArtifactFile.bind(terminalArtifacts),
    revokeTerminalFileGrantsForClient:
      terminalArtifacts.revokeTerminalFileGrantsForClient.bind(terminalArtifacts),
    readFileExplorerDir: watches.readFileExplorerDir.bind(watches),
    watchFileExplorer: watches.watchFileExplorer.bind(watches),
    readFileExplorerPreview: reads.readFileExplorerPreview.bind(reads),
    readChatImagePreview: reads.readChatImagePreview.bind(reads),
    readFileExplorerChunk: reads.readFileExplorerChunk.bind(reads),
    readHostFileChunk: reads.readHostFileChunk.bind(reads),
    readDocPreviewFile: reads.readDocPreviewFile.bind(reads),
    readDocPreviewChunk: reads.readDocPreviewChunk.bind(reads),
    writeFileExplorerFile: mutations.writeFileExplorerFile.bind(mutations),
    formatFileExplorerText: mutations.formatFileExplorerText.bind(mutations),
    writeFileExplorerFileBase64: mutations.writeFileExplorerFileBase64.bind(mutations),
    writeFileExplorerFileBase64Chunk: mutations.writeFileExplorerFileBase64Chunk.bind(mutations),
    createFileExplorerFile: mutations.createFileExplorerFile.bind(mutations),
    createFileExplorerDir: mutations.createFileExplorerDir.bind(mutations),
    createFileExplorerDirNoClobber: mutations.createFileExplorerDirNoClobber.bind(mutations),
    commitFileExplorerUpload: mutations.commitFileExplorerUpload.bind(mutations),
    replaceFileExplorerFileWithUpload: mutations.replaceFileExplorerFileWithUpload.bind(mutations),
    renameFileExplorerPath: mutations.renameFileExplorerPath.bind(mutations),
    copyFileExplorerPath: mutations.copyFileExplorerPath.bind(mutations),
    deleteFileExplorerPath: mutations.deleteFileExplorerPath.bind(mutations),
    searchRuntimeFiles: search.searchRuntimeFiles.bind(search),
    listRuntimeFiles: search.listRuntimeFiles.bind(search),
    listRuntimeMarkdownDocuments: access.listRuntimeMarkdownDocuments.bind(access),
    pathsExistRuntimeFiles: access.pathsExistRuntimeFiles.bind(access),
    hostPathsExistRuntimeFiles: access.hostPathsExistRuntimeFiles.bind(access),
    statRuntimeFile: access.statRuntimeFile.bind(access),
    stagedFileSaves: files.stagedSaves
  } satisfies RuntimeFileCommandSurface)
}
