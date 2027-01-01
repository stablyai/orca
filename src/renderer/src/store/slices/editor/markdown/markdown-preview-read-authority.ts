import type { OpenFile } from '../types/open-file'

type FileReadAuthority = Pick<
  OpenFile,
  'externalSshTargetId' | 'terminalArtifactGrantId' | 'readOnly' | 'hostBrowse'
>

/** A preview reads its source's file, so it must read with the same host, grant and client-local flag (#31034). */
export function inheritFileReadAuthority(
  file: FileReadAuthority,
  source: FileReadAuthority | undefined
): FileReadAuthority {
  return {
    externalSshTargetId: file.externalSshTargetId ?? source?.externalSshTargetId,
    terminalArtifactGrantId: file.terminalArtifactGrantId ?? source?.terminalArtifactGrantId,
    readOnly: file.readOnly === true || source?.readOnly === true ? true : undefined,
    // A Host file's preview is left out of the window's session writes, like its source.
    hostBrowse: file.hostBrowse === true || source?.hostBrowse === true ? true : undefined
  }
}
