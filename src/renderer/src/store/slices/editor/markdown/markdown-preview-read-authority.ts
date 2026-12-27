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
    // Why: a Host file's preview is session-only like its source, so the session never restores it.
    hostBrowse: file.hostBrowse === true || source?.hostBrowse === true ? true : undefined
  }
}
