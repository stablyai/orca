import type React from 'react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { PairedServerBotsView } from '../../../../shared/bots/paired-server-bots'

export { usePairedServerBots } from './use-paired-server-bots'

/**
 * A paired web window's bots on the servers its server is paired to, under each server's name.
 * Read only: this window reaches them only through its server, which can't carry a bot's chat.
 */
export function PairedServerBotsList({
  servers
}: {
  servers: readonly PairedServerBotsView[]
}): React.JSX.Element | null {
  const t = useTranslate()
  if (servers.length === 0) {
    return null
  }
  return (
    <div className="flex flex-col pt-1" data-paired-server-bots="">
      {servers.map((server) => {
        const note = t(
          'bots.pairedServers.readOnly',
          'On {{server}}, read only here. Open its chats in Orca on {{server}} or a window paired to it.',
          { server: server.name }
        )
        return (
          <section key={server.key} aria-label={server.name} className="flex flex-col">
            <div className="flex items-center gap-1 px-2 pt-1.5 pb-0.5 text-xs text-muted-foreground">
              <span className="truncate">
                {t('bots.pairedServers.on', 'On {{server}}', { server: server.name })}
              </span>
            </div>
            {server.bots === null ? (
              <div className="px-2 pb-1 text-xs text-muted-foreground">
                {t('bots.pairedServers.unreachable', 'Can’t reach {{server}} right now.', {
                  server: server.name
                })}
              </div>
            ) : server.bots.length === 0 ? (
              <div className="px-2 pb-1 text-xs text-muted-foreground">
                {t('bots.pairedServers.none', 'No bots on {{server}}.', { server: server.name })}
              </div>
            ) : (
              server.bots.map((bot) => (
                <Tooltip key={bot.id}>
                  <TooltipTrigger asChild>
                    <div
                      tabIndex={0}
                      aria-label={`${bot.name}, ${note}`}
                      className={cn(
                        'flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-sm',
                        bot.paused && 'opacity-60'
                      )}
                    >
                      <AgentIcon agent={bot.agent} size={14} className="size-3.5 shrink-0" />
                      <span className="min-w-0 truncate">{bot.name}</span>
                      <span className="ml-auto shrink-0 truncate text-xs text-muted-foreground">
                        {bot.paused ? t('bots.pairedServers.paused', 'Paused') : server.name}
                      </span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="right" sideOffset={6} className="max-w-64">
                    {bot.specialty ? <div>{bot.specialty}</div> : null}
                    <div className={cn(bot.specialty && 'mt-1 text-muted-foreground')}>{note}</div>
                  </TooltipContent>
                </Tooltip>
              ))
            )}
          </section>
        )
      })}
    </div>
  )
}
