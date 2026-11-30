import { createContext, Suspense, useCallback, useContext, useState, type ReactNode } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'

const BotSlackSetupDialog = lazyWithRetry(() =>
  import('./BotSlackSetupDialog').then((module) => ({ default: module.BotSlackSetupDialog }))
)

const SlackPermissionUpdate = createContext<((bot: Bot, teamId: string) => void) | null>(null)

export function useSlackPermissionUpdate(): ((bot: Bot, teamId: string) => void) | null {
  return useContext(SlackPermissionUpdate)
}

export function BotSlackPermissionUpdateProvider({
  children
}: {
  children: ReactNode
}): React.JSX.Element {
  const [target, setTarget] = useState<{ key: string; bot: Bot; teamId: string } | null>(null)
  const start = useCallback((bot: Bot, teamId: string) => {
    const key = `${botRefKey(bot)}\u0000${teamId}`
    setTarget((current) => (current?.key === key ? current : { key, bot, teamId }))
  }, [])

  // Slack approval can open an Orca browser tab, pausing the chat that started it.
  return (
    <SlackPermissionUpdate.Provider value={start}>
      {children}
      {target ? (
        <Suspense fallback={null}>
          <BotSlackSetupDialog
            key={target.key}
            bot={target.bot}
            teamId={target.teamId}
            open
            onOpenChange={(open) => {
              if (!open) {
                setTarget((current) => (current === target ? null : current))
              }
            }}
          />
        </Suspense>
      ) : null}
    </SlackPermissionUpdate.Provider>
  )
}
