import { Check, CircleHelp } from 'lucide-react'
import { openBotHomeTab } from '@/lib/bot-catalog'
import type { Bot } from '../../../../../shared/bot-types'
import { openBotSession } from '../bot-session-open'
import type { Notice } from './model'

export type Destination = Notice & { bot: Bot }
export function Badges({ items }: { items: Destination[] }) {
  return (
    <>
      {(['ask', 'done', 'update'] as const).map((kind) => {
        const matches = items.filter((n) => n.kind === kind).sort((a, b) => a.at - b.at)
        const target = matches[0]
        if (!target) {
          return null
        }
        const label = `${kind === 'ask' ? '待答' : kind === 'done' ? '完成未读' : '有更新'} ${matches.length}`
        return (
          <button
            type="button"
            key={kind}
            aria-label={label}
            title={label}
            className="relative inline-flex h-5 shrink-0 items-center gap-0.5 rounded px-1 text-[11px] font-medium tabular-nums hover:bg-sidebar-accent focus-visible:ring-1 focus-visible:ring-ring"
            style={{
              color:
                kind === 'ask'
                  ? 'light-dark(#985400,#ffbd57)'
                  : kind === 'done'
                    ? 'light-dark(#06724c,#5eddab)'
                    : 'inherit',
              borderLeft: kind === 'ask' ? '2px solid currentColor' : undefined
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              if (target.home) {
                void openBotHomeTab(target.bot)
              } else {
                openBotSession(target.bot, target.chatId)
              }
            }}
          >
            {kind === 'ask' ? (
              <CircleHelp size={13} />
            ) : kind === 'done' ? (
              <Check size={14} />
            ) : (
              '有更新'
            )}
            {matches.length}
          </button>
        )
      })}
    </>
  )
}
