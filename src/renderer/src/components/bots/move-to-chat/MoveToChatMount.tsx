import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useMoveToChatRequest } from './move-to-chat-open'

const Flow = lazyWithRetry(() =>
  import('./MoveToChatFlow').then((module) => ({
    default: module.MoveToChatFlow
  }))
)

export function MoveToChatMount(): React.JSX.Element | null {
  const request = useMoveToChatRequest()
  return request ? (
    <Suspense fallback={null}>
      <Flow key={request.key} request={request} />
    </Suspense>
  ) : null
}
