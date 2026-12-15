import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownToLine, Filter, Hash, Search } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { channelOfMessage } from '../../../../../shared/antigravity-swarm/antigravity-swarm-channels'
import type {
  SwarmBoardMessage,
  SwarmMember,
  SwarmSnapshot
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import {
  extractSeqReferences,
  formatSwarmShortTime,
  isCoordinatorMember,
  memberRoleDisplay,
  sortSwarmMembers
} from './swarm-board-model'
import { SwarmRoleBadge } from './SwarmMemberStatusBadge'

type SwarmFeedTabProps = {
  snapshot: SwarmSnapshot
  hasMoreMessages: boolean
  isLoadingMoreMessages: boolean
  onLoadOlderMessages: (fromSeq?: number) => Promise<void>
  highlightedSeq: number | null
  initialAgentFilter?: string | null
  onClearAgentFilter?: () => void
  onSelectSeq: (seq: number) => void
  onOpenMember: (member: SwarmMember) => void
  onInsertMention?: (mentionText: string) => void
}

const ALL_VALUE = '__all__'

function controlSummaryText(msg: SwarmBoardMessage): string {
  const control = msg.control
  if (!control) {
    return msg.text
  }
  const members = control.members?.length ? ` (${control.members.join(', ')})` : ''
  return `${control.op} #${control.channel}${members}`
}

export function SwarmFeedTab({
  snapshot,
  hasMoreMessages,
  isLoadingMoreMessages,
  onLoadOlderMessages,
  highlightedSeq,
  initialAgentFilter = null,
  onClearAgentFilter,
  onSelectSeq,
  onOpenMember,
  onInsertMention
}: SwarmFeedTabProps): React.JSX.Element {
  const t = useTranslate()
  const [channelFilter, setChannelFilter] = useState<string>(ALL_VALUE)
  const [agentFilter, setAgentFilter] = useState<string>(initialAgentFilter ?? ALL_VALUE)
  const [searchQuery, setSearchQuery] = useState('')
  const [followTail, setFollowTail] = useState(true)

  const scrollRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const pagedSeqRef = useRef<number | null>(null)

  useEffect(() => {
    if (initialAgentFilter) {
      setAgentFilter(initialAgentFilter)
    }
  }, [initialAgentFilter])

  const memberByName = useMemo(() => {
    const map = new Map<string, SwarmMember>()
    for (const member of snapshot.members) {
      map.set(member.name, member)
    }
    return map
  }, [snapshot.members])

  const orderedMembers = useMemo(() => sortSwarmMembers(snapshot.members), [snapshot.members])
  const coordinatorLastRead = useMemo(() => {
    const coord = snapshot.members.find((m) => isCoordinatorMember(m))
    return coord ? coord.lastReadSeq : snapshot.head
  }, [snapshot.head, snapshot.members])

  const channels = useMemo(() => {
    const names = new Set<string>(['main'])
    for (const ch of snapshot.channels) {
      names.add(ch.name)
    }
    for (const msg of snapshot.messages) {
      names.add(channelOfMessage(msg))
    }
    return Array.from(names)
  }, [snapshot.channels, snapshot.messages])

  const filteredMessages = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase()
    return snapshot.messages.filter((msg) => {
      if (channelFilter !== ALL_VALUE && channelOfMessage(msg) !== channelFilter) {
        return false
      }
      if (agentFilter !== ALL_VALUE) {
        const matchesAuthor = msg.agent === agentFilter
        const matchesMention = msg.mentions.includes(agentFilter)
        if (!matchesAuthor && !matchesMention) {
          return false
        }
      }
      if (needle) {
        const hay = `${msg.agent} ${msg.text} #${msg.seq}`.toLowerCase()
        if (!hay.includes(needle)) {
          return false
        }
      }
      return true
    })
  }, [agentFilter, channelFilter, searchQuery, snapshot.messages])

  useEffect(() => {
    if (highlightedSeq === null) {
      pagedSeqRef.current = null
      return
    }
    const el = rowRefs.current.get(highlightedSeq)
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'auto' })
      return
    }
    const oldestSeq = snapshot.messages[0]?.seq
    if (
      hasMoreMessages &&
      !isLoadingMoreMessages &&
      oldestSeq !== undefined &&
      highlightedSeq < oldestSeq &&
      pagedSeqRef.current !== highlightedSeq
    ) {
      pagedSeqRef.current = highlightedSeq
      void onLoadOlderMessages(highlightedSeq)
    }
  }, [
    filteredMessages.length,
    hasMoreMessages,
    highlightedSeq,
    isLoadingMoreMessages,
    onLoadOlderMessages,
    snapshot.messages
  ])

  useEffect(() => {
    if (!followTail || highlightedSeq !== null) {
      return
    }
    const container = scrollRef.current
    if (container) {
      container.scrollTop = container.scrollHeight
    }
  }, [filteredMessages.length, followTail, highlightedSeq])

  const firstUnreadSeq = useMemo(() => {
    if (coordinatorLastRead <= 0 || coordinatorLastRead >= snapshot.head) {
      return null
    }
    const first = filteredMessages.find((msg) => !msg.control && msg.seq > coordinatorLastRead)
    return first ? first.seq : null
  }, [coordinatorLastRead, filteredMessages, snapshot.head])

  const registerRowRef = useCallback((seq: number, el: HTMLDivElement | null) => {
    if (el) {
      rowRefs.current.set(seq, el)
    } else {
      rowRefs.current.delete(seq)
    }
  }, [])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border/60 px-4 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-40 flex-1">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={t(
                'components.native-chat.swarm.feed.searchPlaceholder',
                'Filter posts…'
              )}
              aria-label={t('components.native-chat.swarm.feed.searchPlaceholder', 'Filter posts…')}
              density="compact"
              inset="leadingIcon"
            />
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="xs" className="shrink-0">
                <Filter aria-hidden />
                <span>
                  {agentFilter === ALL_VALUE
                    ? t('components.native-chat.swarm.feed.allMembers', 'All members')
                    : `@${agentFilter}`}
                </span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuRadioGroup
                value={agentFilter}
                onValueChange={(value) => {
                  setAgentFilter(value)
                  if (value === ALL_VALUE) {
                    onClearAgentFilter?.()
                  }
                }}
              >
                <DropdownMenuRadioItem value={ALL_VALUE}>
                  {t('components.native-chat.swarm.feed.allMembers', 'All members')}
                </DropdownMenuRadioItem>
                <DropdownMenuSeparator />
                {orderedMembers.map((member) => (
                  <DropdownMenuRadioItem key={member.name} value={member.name}>
                    @{member.name}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          {onInsertMention ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="shrink-0"
              onClick={() => onInsertMention('@all ')}
            >
              <span>{t('components.native-chat.swarm.feed.mentionAll', '@all')}</span>
            </Button>
          ) : null}

          <Button
            type="button"
            variant={followTail ? 'secondary' : 'ghost'}
            size="xs"
            className="shrink-0"
            aria-pressed={followTail}
            onClick={() => setFollowTail((prev) => !prev)}
          >
            <ArrowDownToLine aria-hidden />
            <span>{t('components.native-chat.swarm.feed.follow', 'Follow')}</span>
          </Button>
        </div>

        {channels.length > 1 ? (
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              variant={channelFilter === ALL_VALUE ? 'secondary' : 'ghost'}
              size="xs-compact"
              onClick={() => setChannelFilter(ALL_VALUE)}
            >
              {t('components.native-chat.swarm.feed.allChannels', 'All channels')}
            </Button>
            {channels.map((ch) => (
              <Button
                key={ch}
                type="button"
                variant={channelFilter === ch ? 'secondary' : 'ghost'}
                size="xs-compact"
                onClick={() => setChannelFilter(ch)}
              >
                <Hash aria-hidden />
                <span>{ch}</span>
              </Button>
            ))}
          </div>
        ) : null}
      </div>

      <div
        ref={scrollRef}
        className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3"
      >
        {hasMoreMessages ? (
          <div className="flex justify-center pb-1">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={isLoadingMoreMessages}
              onClick={() => void onLoadOlderMessages()}
            >
              {isLoadingMoreMessages ? <LoadingSpinner className="size-3" /> : null}
              <span>
                {t('components.native-chat.swarm.feed.loadEarlier', 'Load earlier messages')}
              </span>
            </Button>
          </div>
        ) : null}

        {filteredMessages.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">
            {t('components.native-chat.swarm.feed.empty', 'No matching board messages.')}
          </p>
        ) : (
          filteredMessages.map((msg) => {
            const author = memberByName.get(msg.agent)
            const role = author ? memberRoleDisplay(author) : null
            const channelName = channelOfMessage(msg)
            const seqRefs = msg.control ? [] : extractSeqReferences(msg.text, msg.seq)
            const isHighlighted = highlightedSeq === msg.seq

            return (
              <div key={msg.seq} ref={(el) => registerRowRef(msg.seq, el)} className="space-y-1.5">
                {firstUnreadSeq === msg.seq ? (
                  <div className="flex items-center gap-2 py-1 text-2xs font-medium text-chat-unread">
                    <span className="h-px flex-1 bg-border" />
                    <span>{t('components.native-chat.swarm.feed.unreadDivider', 'New posts')}</span>
                    <span className="h-px flex-1 bg-border" />
                  </div>
                ) : null}

                {msg.control ? (
                  <div className="flex items-center gap-2 rounded-md border border-border/60 bg-muted/30 px-2.5 py-1 text-2xs text-muted-foreground">
                    <span className="font-mono tabular-nums">#{msg.seq}</span>
                    <span className="font-medium text-foreground">{msg.agent}</span>
                    <span className="min-w-0 flex-1 truncate">{controlSummaryText(msg)}</span>
                    <span className="shrink-0 tabular-nums">
                      {formatSwarmShortTime(msg.ts, msg.time)}
                    </span>
                  </div>
                ) : (
                  <article
                    className={cn(
                      'space-y-1.5 rounded-lg border bg-card p-3 transition-colors',
                      isHighlighted ? 'border-ring ring-2 ring-ring' : 'border-border'
                    )}
                  >
                    <header className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                          #{msg.seq}
                        </span>
                        {author ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs-compact"
                            onClick={() => onOpenMember(author)}
                          >
                            <span className="font-semibold text-foreground">{msg.agent}</span>
                          </Button>
                        ) : (
                          <span className="text-xs font-semibold text-foreground">{msg.agent}</span>
                        )}
                        {role ? <SwarmRoleBadge role={role} /> : null}
                        {channelName !== 'main' ? (
                          <Badge variant="compactSubtle">#{channelName}</Badge>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="text-2xs text-muted-foreground tabular-nums">
                          {formatSwarmShortTime(msg.ts, msg.time)}
                        </span>
                        {onInsertMention ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs-compact"
                            onClick={() => onInsertMention(`@${msg.agent} `)}
                          >
                            @{msg.agent}
                          </Button>
                        ) : null}
                      </div>
                    </header>

                    <div className="text-sm text-chat-foreground">
                      <NativeChatMarkdown content={msg.text} renderImages={false} />
                    </div>

                    {seqRefs.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {seqRefs.map((refSeq) => (
                          <Button
                            key={refSeq}
                            type="button"
                            variant="outline"
                            size="xs-compact"
                            onClick={() => onSelectSeq(refSeq)}
                          >
                            #{refSeq}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </article>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
