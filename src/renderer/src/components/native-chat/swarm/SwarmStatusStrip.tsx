import { AlertTriangle, ChevronRight, Network } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { useTranslate } from '@/i18n/use-translate'
import type { SwarmSnapshot } from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import { NativeChatComposerTabStrip } from '../composer/controls/NativeChatComposerTabStrip'
import {
  stripSwarmMemberPrefix,
  summarizeSwarmCounts,
  type SwarmBoardTab
} from './swarm-board-model'

export type SwarmStatusStripProps = {
  snapshot: SwarmSnapshot
  onOpenBoard: (initialTab?: SwarmBoardTab) => void
  onSelectMember?: (memberName: string, conversationId: string) => void
}

export function SwarmStatusStrip({
  snapshot,
  onOpenBoard,
  onSelectMember
}: SwarmStatusStripProps): React.JSX.Element | null {
  const t = useTranslate()
  const counts = summarizeSwarmCounts(snapshot)
  const topAttention = snapshot.systemAttention[0] ?? null
  const isMac = typeof navigator !== 'undefined' && navigator.userAgent.includes('Mac')
  const title = snapshot.title || t('components.native-chat.swarm.untitled', 'Swarm')

  return (
    <NativeChatComposerTabStrip layout="stack" data-native-chat-swarm-strip="true">
      <div className="flex min-w-0 items-center gap-2 py-1 pr-1 pl-3">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-foreground">
            {counts.active > 0 ? (
              <span
                aria-hidden
                className="inline-block size-2 shrink-0 rounded-full bg-agent-working"
              />
            ) : (
              <Network aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate font-medium">{title}</span>
          </span>

          <span className="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
            {counts.active > 0 ? (
              <span className="text-agent-working-text">
                {t('components.native-chat.swarm.counts.active', '{{count}} active', {
                  count: counts.active
                })}
              </span>
            ) : null}
            {counts.waiting > 0 ? (
              <span>
                {t('components.native-chat.swarm.counts.waiting', '{{count}} waiting', {
                  count: counts.waiting
                })}
              </span>
            ) : null}
            {counts.killed > 0 ? (
              <span>
                {t('components.native-chat.swarm.counts.killed', '{{count}} killed', {
                  count: counts.killed
                })}
              </span>
            ) : null}
            {counts.active === 0 && counts.waiting === 0 && counts.killed === 0 ? (
              <span>
                {t('components.native-chat.swarm.counts.workers', '{{count}} workers', {
                  count: counts.totalWorkers
                })}
              </span>
            ) : null}
          </span>

          {counts.unread > 0 ? (
            <Badge variant="compactOutline" className="shrink-0">
              {t('components.native-chat.swarm.unreadBadge', '{{count}} unread', {
                count: counts.unread
              })}
            </Badge>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <ShortcutKeyCombo
            keys={[isMac ? '⌥' : 'Alt', 'S']}
            size="compact"
            className="hidden sm:inline-flex"
          />
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => onOpenBoard(topAttention ? 'overview' : 'board')}
          >
            <span>{t('components.native-chat.swarm.openBoard', 'Open Swarm Board')}</span>
            <ChevronRight aria-hidden className="size-3" />
          </Button>
        </div>
      </div>

      {topAttention ? (
        <div className="flex items-center justify-between gap-2 border-t border-border/60 py-1 pr-1 pl-3">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="min-w-0 max-w-full"
            onClick={() => {
              if (onSelectMember && topAttention.conversationId) {
                onSelectMember(topAttention.member, topAttention.conversationId)
              } else {
                onOpenBoard('overview')
              }
            }}
          >
            <AlertTriangle aria-hidden className="size-3 shrink-0 text-chat-warning" />
            <span className="truncate text-chat-warning">
              {topAttention.member}:{' '}
              {stripSwarmMemberPrefix(topAttention.member, topAttention.text)}
            </span>
          </Button>
        </div>
      ) : null}
    </NativeChatComposerTabStrip>
  )
}
