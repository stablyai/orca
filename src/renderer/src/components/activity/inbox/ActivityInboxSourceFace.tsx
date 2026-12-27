import React from 'react'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import type { ActivitySourceNode } from './activity-source-filter'

/** A source's name, led by its bot's avatar when a bot is the source. */
export function ActivityInboxSourceFace({
  source
}: {
  source: Pick<ActivitySourceNode, 'label'> & { bot?: ActivitySourceNode['bot'] }
}): React.JSX.Element {
  return (
    <>
      {source.bot ? (
        <BotAvatar bot={source.bot} className="size-3.5 shrink-0 rounded-full text-[8px]" />
      ) : null}
      <span className="min-w-0 truncate">{source.label}</span>
    </>
  )
}
