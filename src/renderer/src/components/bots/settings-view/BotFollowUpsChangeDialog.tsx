import { Suspense, useSyncExternalStore } from 'react'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import {
  isBotFollowUpsChangeDialogOpen,
  subscribeBotFollowUpsChangeDialog
} from './bot-follow-ups-change-dialog-state'

const BotFollowUpsChangeDialogSurface = lazy(() => import('./BotFollowUpsChangeDialogSurface'))

/** The one-time follow-ups notice's "How it works", loaded only once opened. */
export default function BotFollowUpsChangeDialog(): React.JSX.Element | null {
  const open = useSyncExternalStore(
    subscribeBotFollowUpsChangeDialog,
    isBotFollowUpsChangeDialogOpen,
    isBotFollowUpsChangeDialogOpen
  )
  if (!useLatchedOpen(open)) {
    return null
  }
  return (
    <Suspense fallback={null}>
      <BotFollowUpsChangeDialogSurface />
    </Suspense>
  )
}
