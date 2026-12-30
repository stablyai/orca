// A computer's page refuses to remove it; an app page asks the app. Keep native push-registration imports outside the bundle; the page has no credential/gateway client.
import type { QueryClient } from '@tanstack/react-query'
import { readPageComputers } from '../mobile-web-shell/bridge/app-page/page-computers'
import { hostQueryPersistenceOf } from '../query/host-query-persistence'
import { keepNativeHostQueries } from '../query/native-query-persistence'
import { PageHostRemovalUnavailableError } from './page-host-removal-refusal'

export async function removeHostAndCloseClient(
  hostId: string,
  _forgetHostClient: (hostId: string) => void,
  queryClient: QueryClient
): Promise<void> {
  const computers = readPageComputers()
  if (computers === null) {
    throw new PageHostRemovalUnavailableError()
  }
  // Stopped first: a row this page saves after the app wiped them would bring them back.
  const persistence = hostQueryPersistenceOf(queryClient, hostId)
  persistence?.stop()
  let done = false
  try {
    ;({ done } = await computers.act({ action: 'remove', hostId }))
  } finally {
    if (!done && persistence !== undefined) {
      keepNativeHostQueries(queryClient, hostId)
    }
  }
  if (!done) {
    throw new PageHostRemovalUnavailableError()
  }
}
