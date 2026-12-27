import type { OpenFile } from '../types/open-file'

type FileReadAuthority = Pick<
  OpenFile,
  'externalSshTargetId' | 'terminalArtifactGrantId' | 'readOnly' | 'hostAuthorizedPath'
>

/** A preview reads its source's file, so it must read with the same host, grant and client-local flag (#31034). */
export function inheritFileReadAuthority(
  file: FileReadAuthority,
  source: FileReadAuthority | undefined
): FileReadAuthority {
  return {
    externalSshTargetId: file.externalSshTargetId ?? source?.externalSshTargetId,
    terminalArtifactGrantId: file.terminalArtifactGrantId ?? source?.terminalArtifactGrantId,
    hostAuthorizedPath: file.hostAuthorizedPath ?? source?.hostAuthorizedPath,
    readOnly: file.readOnly === true || source?.readOnly === true ? true : undefined
  }
}
