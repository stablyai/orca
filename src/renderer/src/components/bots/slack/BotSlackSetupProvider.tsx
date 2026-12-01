import { createContext, Suspense, useCallback, useContext, useState, type ReactNode } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'

const BotSlackSetupDialog = lazyWithRetry(() =>
  import('./BotSlackSetupDialog').then((module) => ({ default: module.BotSlackSetupDialog }))
)

type StartSlackSetup = (bot: Bot, teamId?: string) => void

const SlackSetupContext = createContext<StartSlackSetup | null>(null)

export function useStartSlackSetup(): StartSlackSetup | null {
  return useContext(SlackSetupContext)
}

export function BotSlackSetupProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [target, setTarget] = useState<{ key: string; bot: Bot; teamId?: string } | null>(null)
  const start = useCallback<StartSlackSetup>((bot, teamId) => {
    const key = JSON.stringify([botRefKey(bot), teamId])
    setTarget((current) => (current?.key === key ? current : { key, bot, teamId }))
  }, [])

  // Opening Slack on a paired host can hide the chat or unmount Settings.
  return (
    <SlackSetupContext.Provider value={start}>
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
    </SlackSetupContext.Provider>
  )
}
