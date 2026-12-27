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
  const hostAuthorizedPath = file.hostAuthorizedPath ?? source?.hostAuthorizedPath
  return {
    externalSshTargetId: file.externalSshTargetId ?? source?.externalSshTargetId,
    terminalArtifactGrantId: hostAuthorizedPath
      ? source?.hostAuthorizedPath && source.terminalArtifactGrantId
      : (file.terminalArtifactGrantId ?? source?.terminalArtifactGrantId),
    hostAuthorizedPath,
    readOnly: file.readOnly === true || source?.readOnly === true ? true : undefined
  }
}
