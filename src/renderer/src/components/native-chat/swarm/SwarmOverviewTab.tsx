import { useMemo } from 'react'
import { AlertTriangle, CheckCircle2, Cloud, Compass, ExternalLink } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { useTranslate } from '@/i18n/use-translate'
import type {
  SwarmMember,
  SwarmScreenshotRef,
  SwarmSnapshot
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import { sortSwarmMembers, stripSwarmMemberPrefix, summarizeSwarmCounts } from './swarm-board-model'
import { SwarmFrameGallery } from './SwarmFrameGallery'
import {
  SwarmAttentionBadge,
  SwarmStatusDot,
  SwarmWorkstreamStateBadge
} from './SwarmMemberStatusBadge'

type SwarmOverviewTabProps = {
  snapshot: SwarmSnapshot
  loadFrameDataUrl: (framePath: string) => Promise<string | null>
  onOpenMember: (member: SwarmMember) => void
  onJumpToSeq: (seq: number) => void
}

function isDoneTaskStatus(status: string): boolean {
  const lower = status.trim().toLowerCase()
  return lower === 'done' || lower === 'completed' || lower === 'passed' || lower === 'merged'
}

export function SwarmOverviewTab({
  snapshot,
  loadFrameDataUrl,
  onOpenMember,
  onJumpToSeq
}: SwarmOverviewTabProps): React.JSX.Element {
  const t = useTranslate()
  const memberByName = useMemo(() => {
    const map = new Map<string, SwarmMember>()
    for (const member of snapshot.members) {
      map.set(member.name, member)
    }
    return map
  }, [snapshot.members])

  const counts = useMemo(() => summarizeSwarmCounts(snapshot), [snapshot])
  const orderedMembers = useMemo(() => sortSwarmMembers(snapshot.members), [snapshot.members])

  const plan = snapshot.plan
  const view = snapshot.view

  const planProgress = useMemo(() => {
    if (!plan) {
      return null
    }
    const entries = Object.entries(plan.tasks)
    const total = entries.length
    const done = entries.filter(([, status]) => isDoneTaskStatus(status)).length
    return { done, total, percent: total > 0 ? Math.round((done / total) * 100) : 0 }
  }, [plan])

  const reelFrames = view?.reel?.frames
  const combinedFrames = useMemo<SwarmScreenshotRef[]>(() => {
    const list: SwarmScreenshotRef[] = []
    if (reelFrames) {
      list.push(...reelFrames)
    }
    list.push(...snapshot.frames)
    return list
  }, [reelFrames, snapshot.frames])

  const goalTitle = plan?.goal?.title || view?.goal?.title || view?.headline || snapshot.title
  const goalLine = plan?.goal?.line || view?.goal?.line || view?.runningSummary || ''

  return (
    <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-3">
      {!snapshot.sourceAnchor.isLocal ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs text-status-warning-text"
        >
          <Cloud aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <span className="font-medium">
              {t('components.native-chat.swarm.remoteAnchor.title', 'Remote board anchor')}
            </span>
            {' · '}
            <span>
              {t(
                'components.native-chat.swarm.remoteAnchor.detail',
                'This swarm coordinates over {{backend}} ({{swarmId}}). Showing local mirror and synced board entries.',
                {
                  backend: snapshot.sourceAnchor.backend || 'remote',
                  swarmId: snapshot.sourceAnchor.swarmId || snapshot.id
                }
              )}
            </span>
          </div>
        </div>
      ) : null}

      {snapshot.systemAttention.length > 0 ? (
        <section className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/10 p-3">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-destructive">
            <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
            <span>
              {t('components.native-chat.swarm.attention.heading', 'Needs attention ({{count}})', {
                count: snapshot.systemAttention.length
              })}
            </span>
          </div>
          <div className="space-y-1.5">
            {snapshot.systemAttention.map((item) => {
              const member = memberByName.get(item.member)
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <SwarmAttentionBadge kind={item.kind} />
                      <span className="text-xs font-medium text-foreground">{item.member}</span>
                      <span className="text-xs text-muted-foreground">
                        {stripSwarmMemberPrefix(item.member, item.text)}
                      </span>
                    </div>
                    {item.detail ? (
                      <p className="truncate text-2xs text-muted-foreground">{item.detail}</p>
                    ) : null}
                  </div>
                  {member ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      className="shrink-0"
                      onClick={() => onOpenMember(member)}
                    >
                      {t('components.native-chat.swarm.attention.inspect', 'Inspect')}
                    </Button>
                  ) : null}
                </div>
              )
            })}
          </div>
        </section>
      ) : null}

      <section className="space-y-2 rounded-lg border border-border bg-card p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-1.5 text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
              <Compass aria-hidden className="size-3.5 shrink-0" />
              <span>{t('components.native-chat.swarm.overview.goal', 'Goal')}</span>
            </div>
            <h2 className="text-sm font-semibold text-foreground">
              {goalTitle || t('components.native-chat.swarm.untitled', 'Swarm')}
            </h2>
            {goalLine ? <p className="text-xs text-muted-foreground">{goalLine}</p> : null}
          </div>
          {view?.phase ? (
            <Badge variant="compactOutline">
              {view.phase.label} ({view.phase.index}/{view.phase.total})
            </Badge>
          ) : null}
        </div>

        {planProgress && planProgress.total > 0 ? (
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
              <span>
                {t('components.native-chat.swarm.overview.taskProgress', 'Task progress')}
              </span>
              <span>
                {t('components.native-chat.swarm.overview.completedOf', '{{done}} of {{total}}', {
                  done: planProgress.done,
                  total: planProgress.total
                })}
              </span>
            </div>
            <Progress value={planProgress.percent} />
          </div>
        ) : null}
      </section>

      {plan && plan.threads.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
            {t('components.native-chat.swarm.overview.workstreams', 'Workstreams')}
          </h3>
          <div className="space-y-2">
            {plan.threads.map((thread) => {
              const threadDone = thread.tasks.filter((taskId) =>
                isDoneTaskStatus(plan.tasks[taskId] ?? '')
              ).length
              return (
                <div
                  key={thread.id}
                  className="space-y-2 rounded-lg border border-border bg-card p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">{thread.title}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {t(
                        'components.native-chat.swarm.overview.completedOf',
                        '{{done}} of {{total}}',
                        {
                          done: threadDone,
                          total: thread.tasks.length
                        }
                      )}
                    </span>
                  </div>
                  {thread.goal ? (
                    <p className="text-xs text-muted-foreground">{thread.goal}</p>
                  ) : null}
                  {thread.tasks.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {thread.tasks.map((taskId) => {
                        const status = plan.tasks[taskId] ?? 'pending'
                        const done = isDoneTaskStatus(status)
                        const matchedMember = memberByName.get(taskId)
                        return matchedMember ? (
                          <Button
                            key={taskId}
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() => onOpenMember(matchedMember)}
                          >
                            <SwarmStatusDot status={matchedMember.status} />
                            <span>{taskId}</span>
                            <span className="text-muted-foreground">{status}</span>
                          </Button>
                        ) : (
                          <Badge key={taskId} variant={done ? 'success' : 'compactMuted'}>
                            {done ? <CheckCircle2 aria-hidden /> : null}
                            {taskId}: {status}
                          </Badge>
                        )
                      })}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        </section>
      ) : view && view.workstreams.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
            {t('components.native-chat.swarm.overview.workstreams', 'Workstreams')}
          </h3>
          <div className="space-y-2">
            {view.workstreams.map((ws) => (
              <div key={ws.id} className="space-y-1.5 rounded-lg border border-border bg-card p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-foreground">{ws.title}</span>
                  <SwarmWorkstreamStateBadge state={ws.state} />
                </div>
                {ws.note ? <p className="text-xs text-muted-foreground">{ws.note}</p> : null}
                <div className="flex flex-wrap items-center gap-1.5">
                  {ws.owners.map((ownerName) => {
                    const member = memberByName.get(ownerName)
                    return member ? (
                      <Button
                        key={ownerName}
                        type="button"
                        variant="ghost"
                        size="xs-compact"
                        onClick={() => onOpenMember(member)}
                      >
                        <SwarmStatusDot status={member.status} />
                        <span>@{ownerName}</span>
                      </Button>
                    ) : (
                      <Badge key={ownerName} variant="compactMuted">
                        @{ownerName}
                      </Badge>
                    )
                  })}
                  {ws.refs.map((ref) =>
                    'seq' in ref ? (
                      <Button
                        key={`seq-${ref.seq}`}
                        type="button"
                        variant="ghost"
                        size="xs-compact"
                        onClick={() => onJumpToSeq(ref.seq)}
                      >
                        #{ref.seq}
                      </Button>
                    ) : null
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : (
        <section className="space-y-2 rounded-lg border border-border bg-card p-3">
          <h3 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
            {t('components.native-chat.swarm.overview.rosterSummary', 'Active roster')}
          </h3>
          <p className="text-xs text-muted-foreground tabular-nums">
            {t(
              'components.native-chat.swarm.overview.rosterCounts',
              '{{active}} working · {{waiting}} waiting · {{stopped}} stopped · {{killed}} killed',
              {
                active: counts.active,
                waiting: counts.waiting,
                stopped: counts.stopped,
                killed: counts.killed
              }
            )}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {orderedMembers.map((member) => (
              <Button
                key={member.name}
                type="button"
                variant="outline"
                size="xs"
                onClick={() => onOpenMember(member)}
              >
                <SwarmStatusDot status={member.status} />
                <span>{member.name}</span>
              </Button>
            ))}
          </div>
        </section>
      )}

      {view && view.attention.length > 0 ? (
        <section className="space-y-2">
          <h3 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
            {t('components.native-chat.swarm.overview.highlights', 'Narrator highlights')}
          </h3>
          <div className="space-y-1.5">
            {view.attention.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant={item.severity === 'high' ? 'warning' : 'compactMuted'}>
                      {item.kind}
                    </Badge>
                    <span className="text-xs font-medium text-foreground">{item.title}</span>
                  </div>
                  {item.why ? <p className="text-xs text-muted-foreground">{item.why}</p> : null}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1">
                  {item.actions.map((action) =>
                    action.type === 'board_post' ? (
                      <Button
                        key={`${action.type}:${action.target}:${action.label}`}
                        type="button"
                        variant="ghost"
                        size="xs-compact"
                        onClick={() => onJumpToSeq(action.target)}
                      >
                        <ExternalLink aria-hidden />
                        <span>#{action.target}</span>
                      </Button>
                    ) : null
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <SwarmFrameGallery
        frames={combinedFrames}
        loadFrameDataUrl={loadFrameDataUrl}
        onJumpToSeq={onJumpToSeq}
      />
    </div>
  )
}
