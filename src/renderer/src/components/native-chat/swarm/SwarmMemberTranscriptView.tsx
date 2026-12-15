import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, ChevronLeft, RefreshCw, Wrench } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AntigravitySwarmMemberTranscriptResult,
  SwarmMember,
  SwarmMemberTranscriptEntry
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import { NativeChatMarkdown } from '../markdown/NativeChatMarkdown'
import { SwarmMemberStateBadge } from './SwarmMemberStatusBadge'

type SwarmMemberTranscriptViewProps = {
  member: SwarmMember
  loadMemberTranscript: (
    memberName: string,
    beforeStep?: number
  ) => Promise<AntigravitySwarmMemberTranscriptResult>
  onBack: () => void
  onInsertMention?: (mentionText: string) => void
}

export function SwarmMemberTranscriptView({
  member,
  loadMemberTranscript,
  onBack,
  onInsertMention
}: SwarmMemberTranscriptViewProps): React.JSX.Element {
  const t = useTranslate()
  const [entries, setEntries] = useState<SwarmMemberTranscriptEntry[]>([])
  const [totalSteps, setTotalSteps] = useState<number>(member.steps)
  const [hasMore, setHasMore] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isLoadingOlder, setIsLoadingOlder] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadLatest = useCallback(async () => {
    setIsLoading(true)
    setError(null)
    const res = await loadMemberTranscript(member.name)
    if (res.ok) {
      setEntries(res.entries)
      setTotalSteps(res.totalSteps)
      setHasMore(res.hasMore)
    } else {
      setError(res.error)
    }
    setIsLoading(false)
  }, [loadMemberTranscript, member.name])

  useEffect(() => {
    void loadLatest()
  }, [loadLatest])

  const loadOlder = useCallback(async () => {
    const oldest = entries[0]
    if (!oldest || !hasMore || isLoadingOlder) {
      return
    }
    setIsLoadingOlder(true)
    const res = await loadMemberTranscript(member.name, oldest.stepIndex)
    if (res.ok) {
      const byStep = new Map<number, SwarmMemberTranscriptEntry>()
      for (const item of res.entries) {
        byStep.set(item.stepIndex, item)
      }
      for (const item of entries) {
        byStep.set(item.stepIndex, item)
      }
      setEntries(Array.from(byStep.values()).sort((a, b) => a.stepIndex - b.stepIndex))
      setTotalSteps(res.totalSteps)
      setHasMore(res.hasMore)
    }
    setIsLoadingOlder(false)
  }, [entries, hasMore, isLoadingOlder, loadMemberTranscript, member.name])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <Button type="button" variant="ghost" size="xs" onClick={onBack}>
            <ChevronLeft aria-hidden />
            <span>{t('components.native-chat.swarm.transcript.back', 'Back')}</span>
          </Button>
          <span className="truncate text-sm font-semibold text-foreground">{member.name}</span>
          <SwarmMemberStateBadge status={member.status} />
          {member.model ? (
            <span className="hidden font-mono text-2xs text-muted-foreground sm:inline">
              {member.model}
            </span>
          ) : null}
          <span className="text-2xs text-muted-foreground tabular-nums">
            {t('components.native-chat.swarm.members.stepsCount', '{{count}} steps', {
              count: totalSteps,
              defaultValue_one: '{{count}} step'
            })}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {onInsertMention && member.status !== 'killed' ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onInsertMention(`@${member.name} `)}
            >
              <span>@{member.name}</span>
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('components.native-chat.swarm.refresh', 'Refresh')}
            onClick={() => void loadLatest()}
          >
            <RefreshCw aria-hidden />
          </Button>
        </div>
      </div>

      <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-3">
        {hasMore ? (
          <div className="flex justify-center">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={isLoadingOlder}
              onClick={() => void loadOlder()}
            >
              {isLoadingOlder ? <LoadingSpinner className="size-3" /> : null}
              <span>
                {t('components.native-chat.swarm.transcript.loadEarlier', 'Load earlier steps')}
              </span>
            </Button>
          </div>
        ) : null}

        {isLoading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <LoadingSpinner className="size-4" />
            <span>
              {t('components.native-chat.swarm.transcript.loading', 'Loading member transcript…')}
            </span>
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
            <AlertTriangle aria-hidden className="size-4 shrink-0" />
            <span>
              {t(
                'components.native-chat.swarm.transcript.failed',
                'Could not load transcript ({{reason}}).',
                { reason: error }
              )}
            </span>
          </div>
        ) : entries.length === 0 ? (
          <p className="py-10 text-center text-xs text-muted-foreground">
            {t(
              'components.native-chat.swarm.transcript.empty',
              'No transcript steps recorded yet.'
            )}
          </p>
        ) : (
          entries.map((entry) => (
            <article
              key={entry.stepIndex}
              className="space-y-1.5 rounded-lg border border-border bg-card p-3"
            >
              <header className="flex flex-wrap items-center justify-between gap-2 text-2xs text-muted-foreground">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono tabular-nums">#{entry.stepIndex + 1}</span>
                  <Badge variant="compactSubtle">{entry.type}</Badge>
                  {entry.status ? <span>{entry.status}</span> : null}
                </div>
                {entry.toolNames && entry.toolNames.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1">
                    {Array.from(new Set(entry.toolNames)).map((tool) => (
                      <Badge key={tool} variant="compactMuted">
                        <Wrench aria-hidden />
                        {tool}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </header>

              {entry.summary ? (
                <p className="text-xs font-medium text-foreground">{entry.summary}</p>
              ) : null}

              {entry.thinking ? (
                <p className="rounded-md bg-muted/30 px-2.5 py-1.5 text-2xs text-muted-foreground">
                  {entry.thinking}
                </p>
              ) : null}

              {entry.text ? (
                <div className="text-sm text-chat-foreground">
                  <NativeChatMarkdown content={entry.text} renderImages={false} />
                </div>
              ) : null}

              {entry.error ? (
                <div className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
                  {entry.error}
                </div>
              ) : null}
            </article>
          ))
        )}
      </div>
    </div>
  )
}
