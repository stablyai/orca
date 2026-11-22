// Mounts the open cloud bot page, if any. Nothing loads until one opens.
import React, { Suspense, lazy } from 'react'
import { useCloudBotPageRequest } from './cloud-bot-page-open'
import { useCloudBotsAccess } from './use-cloud-bots-access'

const CloudBotPage = lazy(() =>
  import('./CloudBotPage').then((module) => ({ default: module.CloudBotPage }))
)

export function CloudBotPageMount(): React.JSX.Element | null {
  const request = useCloudBotPageRequest()
  const access = useCloudBotsAccess()
  return request && access !== 'off' ? (
    <Suspense fallback={null}>
      <CloudBotPage key={request.key} request={request} />
    </Suspense>
  ) : null
}
