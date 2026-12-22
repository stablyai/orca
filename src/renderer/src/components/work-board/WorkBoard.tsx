import { useState } from 'react'
import { ChevronDown, ChevronRight, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { useRelativeTime } from './use-relative-time'
import type {
  PersistantManagementSummary,
  PersistantWorkBoardItem
} from '../../../../shared/orchestration/persistant-work-board'
import type { PersistantKnowledgeView } from './use-persistant-knowledge'
import { CreateForm, DecisionCard, ProjectTag, QuestionCard } from './WorkBoardCards'

/** An agent stopped on a question for the person; `workId` when its session belongs to a work. */
export type WorkBoardQuestion = {
  key: string
  workId: string | null
  title: string
  question: string
  since: number
}

export type WorkBoardProps = {
  items: PersistantWorkBoardItem[] | null
  summary: PersistantManagementSummary | null
  knowledge: PersistantKnowledgeView[]
  questions: WorkBoardQuestion[]
  unavailable: boolean
  now: number
  /** Display name of a work's project, after matching the workspace project list. */
  projectLabel: (project: string | null) => string | null
  projects: string[]
  current: { title: string; workTitle: string | null } | null
  canOpen: (item: PersistantWorkBoardItem) => boolean
  onOpenWork: (item: PersistantWorkBoardItem) => void
  onOpenQuestion: (question: WorkBoardQuestion) => void
  onResolveDecision: (decisionId: string, option: string) => Promise<boolean>
  onArchive: (item: PersistantWorkBoardItem) => void
  onCreate: (input: {
    title: string
    project: string | null
    objective: string
    acceptance: string
    authority: string
  }) => Promise<boolean>
  onCreateKnowledge: (input: { title: string; body: string }) => Promise<boolean>
  onArchiveKnowledge: (item: PersistantKnowledgeView) => Promise<void>
}

function Section({
  title,
  count,
  tone,
  children,
  defaultOpen = true
}: {
  title: string
  count: number
  tone: 'attention' | 'running' | 'done'
  children: React.ReactNode
  defaultOpen?: boolean
}): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen)
  const dot =
    tone === 'attention'
      ? 'bg-destructive'
      : tone === 'running'
        ? 'bg-chart-2'
        : 'bg-muted-foreground'
  return (
    <section className="flex flex-col">
      <button
        type="button"
        className="flex items-center gap-1.5 px-3 py-1.5 text-left text-2xs font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        <span className={`size-1.5 rounded-full ${dot}`} aria-hidden />
        <span>{title}</span>
        <span className="tabular-nums">{count}</span>
      </button>
      {open && <div className="flex flex-col pb-1">{children}</div>}
    </section>
  )
}

function WorkRow({
  item,
  props,
  detail,
  actions
}: {
  item: PersistantWorkBoardItem
  props: WorkBoardProps
  detail: string
  actions?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const open = props.canOpen(item)
  const time = useRelativeTime(item.lastActivityAt, props.now)
  return (
    <div className="group flex flex-col gap-0.5 rounded-md px-3 py-1.5 hover:bg-accent">
      <div className="flex min-w-0 items-baseline gap-2">
        <button
          type="button"
          disabled={!open}
          title={open ? t('workBoard.openChat', 'Open its chat') : undefined}
          className="min-w-0 flex-1 truncate text-left text-[13px] text-foreground disabled:cursor-default"
          onClick={() => props.onOpenWork(item)}
        >
          <ProjectTag label={props.projectLabel(item.work.project)} />
          {item.work.title}
        </button>
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">{time}</span>
      </div>
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{detail}</span>
        {actions}
      </div>
    </div>
  )
}

function workersText(t: ReturnType<typeof useTranslate>, item: PersistantWorkBoardItem): string {
  const { running, total } = item.workers
  if (total === 0) {
    return t('workBoard.noWorkers', 'No workers yet')
  }
  const workers =
    running > 0
      ? t('workBoard.workersRunning', '{{count}} workers running', {
          count: running,
          defaultValue_one: '{{count}} worker running'
        })
      : t('workBoard.workersTotal', '{{count}} workers', {
          count: total,
          defaultValue_one: '{{count}} worker'
        })
  return `${workers} · ${item.evidence.tasks.length} ${t('workBoard.tasksShort', 'tasks')} · ${item.evidence.dispatches.length} ${t('workBoard.dispatchesShort', 'dispatches')}`
}

function KnowledgeSection({ props }: { props: WorkBoardProps }): React.JSX.Element {
  const t = useTranslate()
  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <section className="border-t border-border px-3 py-2">
      <div className="mb-1 flex items-center gap-2">
        <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
          {t('workBoard.knowledge', 'Knowledge')} ({props.knowledge.length})
        </span>
        <Button size="xs" variant="ghost-muted" onClick={() => setCreating((value) => !value)}>
          {t('workBoard.addKnowledge', 'Add')}
        </Button>
      </div>
      {creating && (
        <form
          className="mb-2 flex flex-col gap-1.5 rounded border border-border bg-card p-2"
          onSubmit={async (event) => {
            event.preventDefault()
            if (!title.trim() || !body.trim()) {
              return
            }
            setBusy(true)
            const ok = await props.onCreateKnowledge({ title: title.trim(), body: body.trim() })
            setBusy(false)
            if (ok) {
              setTitle('')
              setBody('')
              setCreating(false)
            }
          }}
        >
          <Input
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder={t('workBoard.knowledgeTitle', 'Title')}
          />
          <Input
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder={t('workBoard.knowledgeBody', 'What should Persistant remember?')}
          />
          <Button type="submit" size="xs" disabled={busy || !title.trim() || !body.trim()}>
            {t('workBoard.saveKnowledge', 'Save')}
          </Button>
        </form>
      )}
      {props.knowledge.map((item) => (
        <div key={item.id} className="group flex items-start gap-2 py-1">
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs text-foreground">{item.title}</div>
            <div className="line-clamp-2 text-2xs text-muted-foreground">{item.body}</div>
          </div>
          <Button
            size="xs"
            variant="ghost-muted"
            className="opacity-0 group-hover:opacity-100"
            onClick={() => void props.onArchiveKnowledge(item)}
          >
            {t('workBoard.archiveKnowledge', 'Archive')}
          </Button>
        </div>
      ))}
      {props.knowledge.length === 0 && !creating && (
        <p className="text-2xs text-muted-foreground">
          {t('workBoard.noKnowledge', 'No saved knowledge yet.')}
        </p>
      )}
    </section>
  )
}

export function WorkBoard(props: WorkBoardProps): React.JSX.Element {
  const t = useTranslate()
  const [creating, setCreating] = useState(false)
  const items = props.items ?? []
  const byId = new Map(items.map((item) => [item.work.id, item]))
  const needsYou = items.filter((item) => item.group === 'needs-you')
  // A question from a work's chat moves that work up, even when the runtime has not seen it yet.
  const askedWorkIds = new Set(props.questions.flatMap((q) => (q.workId ? [q.workId] : [])))
  const running = items.filter(
    (item) => item.group === 'running' && !askedWorkIds.has(item.work.id)
  )
  const done = items.filter((item) => item.group === 'done' && !askedWorkIds.has(item.work.id))
  const attentionCount =
    props.questions.length +
    needsYou.reduce((sum, item) => sum + Math.max(1, item.decisions.length), 0)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium text-foreground">
            {t('workBoard.heading', 'Work')}
          </div>
          <div className="truncate text-2xs text-muted-foreground">
            {props.current?.workTitle
              ? t('workBoard.currentTracked', 'This chat: {{title}}', {
                  title: props.current.workTitle
                })
              : props.summary
                ? t(
                    'workBoard.summaryWithBlocked',
                    '{{running}} running · {{attention}} need you · {{blocked}} blocked · {{stale}} stale',
                    {
                      running: props.summary.running,
                      attention: attentionCount,
                      blocked: props.summary.blocked,
                      stale: props.summary.stale
                    }
                  )
                : t('workBoard.summary', '{{running}} running · {{attention}} need you', {
                    running: items.filter((i) => i.group === 'running').length,
                    attention: attentionCount
                  })}
          </div>
        </div>
        {props.current && !props.current.workTitle && !creating && (
          <Button size="xs" variant="outline" onClick={() => setCreating(true)}>
            <Plus className="size-3" />
            {t('workBoard.trackShort', 'Track chat')}
          </Button>
        )}
      </div>

      <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto pt-1">
        {creating && <CreateForm props={props} close={() => setCreating(false)} />}

        {props.unavailable && (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {t(
              'workBoard.unavailable',
              "This host's Orca has no work board yet. Questions from agents still appear below."
            )}
          </p>
        )}

        {props.items === null && !props.unavailable ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {t('workBoard.loading', 'Loading…')}
          </p>
        ) : (
          <>
            <Section
              title={t('workBoard.needsYou', 'Needs you')}
              count={attentionCount}
              tone="attention"
            >
              {attentionCount === 0 && (
                <p className="px-3 py-1 text-xs text-muted-foreground">
                  {t('workBoard.nothingNeedsYou', 'Nothing is waiting on you.')}
                </p>
              )}
              {props.questions.map((question) => (
                <QuestionCard key={question.key} question={question} props={props} />
              ))}
              {needsYou.map((item) =>
                item.decisions.length > 0 ? (
                  item.decisions.map((decision) => (
                    <DecisionCard key={decision.id} item={item} decision={decision} props={props} />
                  ))
                ) : (
                  <WorkRow
                    key={item.work.id}
                    item={item}
                    props={props}
                    detail={
                      item.workers.failed > 0
                        ? t('workBoard.failed', '{{count}} workers failed', {
                            count: item.workers.failed,
                            defaultValue_one: '{{count}} worker failed'
                          })
                        : (item.progress?.text ?? t('workBoard.blocked', 'Blocked'))
                    }
                  />
                )
              )}
            </Section>

            <Section
              title={t('workBoard.running', 'In progress')}
              count={running.length + askedWorkIds.size}
              tone="running"
            >
              {[...askedWorkIds].flatMap((id) => {
                const item = byId.get(id)
                return item && item.group !== 'needs-you'
                  ? [
                      <WorkRow
                        key={id}
                        item={item}
                        props={props}
                        detail={t('workBoard.askedYou', 'Asked you a question')}
                      />
                    ]
                  : []
              })}
              {running.map((item) => (
                <WorkRow
                  key={item.work.id}
                  item={item}
                  props={props}
                  detail={[workersText(t, item), item.progress?.text].filter(Boolean).join(' · ')}
                />
              ))}
              {running.length + askedWorkIds.size === 0 && (
                <p className="px-3 py-1 text-xs text-muted-foreground">
                  {t(
                    'workBoard.emptyRunning',
                    'Work appears here when you track a chat or an agent starts workers for one.'
                  )}
                </p>
              )}
            </Section>

            <Section title={t('workBoard.done', 'Done')} count={done.length} tone="done">
              {done.map((item) => (
                <WorkRow
                  key={item.work.id}
                  item={item}
                  props={props}
                  detail={item.progress?.text ?? workersText(t, item)}
                  actions={
                    <Button size="xs" variant="ghost-muted" onClick={() => props.onArchive(item)}>
                      {t('workBoard.archive', 'Archive')}
                    </Button>
                  }
                />
              ))}
              {done.length === 0 && (
                <p className="px-3 py-1 text-xs text-muted-foreground">
                  {t('workBoard.emptyDone', 'Finished work waits here until you archive it.')}
                </p>
              )}
            </Section>

            <KnowledgeSection props={props} />
          </>
        )}
      </div>
    </div>
  )
}
