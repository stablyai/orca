import { useNativeFileSharer } from '../file-sharing/native-file-share'
import { useNativePdfViewer } from '../pdf-viewing/native-pdf-view'

const HOST_FILE_VERBS = ['native.pdf.view', 'native.file.share', 'native.artifact.share'] as const

export type HostFileVerb = (typeof HOST_FILE_VERBS)[number]

function isHostFileVerb(verb: string): verb is HostFileVerb {
  return HOST_FILE_VERBS.some((name) => name === verb)
}

/** The verbs that download a host file for a system viewer or sheet: PDFs to view, any file to share. */
export function useNativeHostFileVerbs(hostId: string, sessionId: string | null) {
  const servePdfView = useNativePdfViewer(hostId, sessionId)
  const sharer = useNativeFileSharer(hostId, sessionId)
  const serve = (verb: HostFileVerb, params: unknown): Promise<unknown> =>
    verb === 'native.pdf.view'
      ? servePdfView(params)
      : verb === 'native.artifact.share'
        ? sharer.serveArtifact(params)
        : sharer.serve(params)
  return { handles: isHostFileVerb, serve }
}
