import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  useHostConnectionInputs,
  useHostScreenConnection
} from '../../transport/connection/client-context-connection-metrics'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'

/** Keeps a preview that waits for its computer loading for as long as the link may still come up: a page is handed its client a moment after it opens. */
export function usePreviewUnlessConnecting(
  preview: MobileFilePreviewResult,
  connection: {
    hostId: string | undefined
    state: ConnectionState
    pairedHostState: ConnectionState
  }
): MobileFilePreviewResult {
  const t = useMobileTranslation()
  const inputs = useHostConnectionInputs(connection.hostId)
  const { waiting: dialing } = useHostScreenConnection(
    connection.pairedHostState,
    inputs,
    t,
    preview.status === 'waiting' ? connection.hostId : undefined
  )
  return preview.status === 'waiting' && (dialing || connection.state === 'connected')
    ? { status: 'loading', message: t('files.filePreviewScreen.loading', 'Loading preview...') }
    : preview
}
