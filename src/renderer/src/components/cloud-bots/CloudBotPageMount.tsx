// Mounts the open cloud bot page, if any. Nothing loads until one opens.
import React, { Suspense, lazy, useEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useCloudBotPageRequest } from './cloud-bot-page-open'
import { useCloudBotsAccess } from './use-cloud-bots-access'

const CloudBotPage = lazy(() =>
  import('./CloudBotPage').then((module) => ({ default: module.CloudBotPage }))
)

export function CloudBotPageMount(): React.JSX.Element | null {
  const request = useCloudBotPageRequest()
  const access = useCloudBotsAccess()
  useEffect(
    () =>
      // Optional like the preload itself: web and test shells have no cloudBots bridge.
      window.api?.cloudBots?.onTakeoverEnded(() =>
        toast.info(
          translate('cloudBots.takeover.ended', 'Your takeover ended, so its workspace closed.')
        )
      ),
    []
  )
  return request && access !== 'off' ? (
    <Suspense fallback={null}>
      <CloudBotPage key={request.key} request={request} />
    </Suspense>
  ) : null
}
