import type {
  DownloadIncomingMessage,
  SpeechDownloadRequest
} from '../speech/speech-model-download-response'

export function electronSpeechDownloadRequest(
  request: Electron.ClientRequest,
  waitForProxy?: () => Promise<void>
): SpeechDownloadRequest {
  let aborted = false
  return {
    setHeader: (name, value) => {
      request.setHeader(name, value)
    },
    listen: ({ error, response, redirect }) => {
      const onResponse = (incoming: Electron.IncomingMessage): void =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron's IncomingMessage is a Readable stream at runtime; its typings omit the stream half.
        response(incoming as unknown as DownloadIncomingMessage)
      request.on('error', error)
      request.on('response', onResponse)
      request.on('redirect', redirect)
      return () => {
        request.off('error', error)
        request.off('response', onResponse)
        request.off('redirect', redirect)
      }
    },
    abort: () => {
      aborted = true
      request.abort()
    },
    end: () => {
      if (!waitForProxy) {
        request.end()
        return
      }
      void waitForProxy()
        .then(() => {
          if (!aborted) {
            request.end()
          }
        })
        .catch((error: unknown) => {
          if (!aborted) {
            request.emit('error', error)
          }
        })
    }
  }
}
