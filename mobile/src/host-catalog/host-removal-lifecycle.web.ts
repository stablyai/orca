// A computer's page refuses to remove it; an app page asks the app. Keep native push-registration imports outside the bundle; the page has no credential/gateway client.
import type { QueryClient } from '@tanstack/react-query'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { hostQueryPersistenceOf } from '../query/host-query-persistence'
import { PageHostRemovalUnavailableError } from './page-host-removal-refusal'

export function removeHostAndCloseClient(
  hostId: string,
  _forgetHostClient: (hostId: string) => void,
  queryClient: QueryClient
): Promise<void> {
  const computers = readPageComputers()
  if (computers === null) {
    return Promise.reject(new PageHostRemovalUnavailableError())
  }
  // Stopped first: a row this page saves after the app wiped them would bring them back.
  hostQueryPersistenceOf(queryClient, hostId)?.stop()
  return computers.act({ action: 'remove', hostId }).then(({ done }) => {
    if (!done) {
      throw new PageHostRemovalUnavailableError()
    }
  })
}
