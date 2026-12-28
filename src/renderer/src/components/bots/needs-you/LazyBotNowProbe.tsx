import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { LazyBackgroundService } from '@/app-shell/LazyBackgroundService'
import type { BotNowProbeProps } from './BotNowProbe'

const BotNowProbe = lazy(() => import('./BotNowProbe'))

/** Loads the bot's Needs you reads only once a bot page is shown. */
export function LazyBotNowProbe(props: BotNowProbeProps): React.JSX.Element {
  return (
    <LazyBackgroundService boundaryId="bots.now-probe">
      <BotNowProbe {...props} />
    </LazyBackgroundService>
  )
}
