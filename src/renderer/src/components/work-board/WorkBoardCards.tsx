import { useState } from 'react'
import { MessageSquare } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { useRelativeTime } from './use-relative-time'
import type { PersistantWorkBoardItem } from '../../../../shared/orchestration/persistant-work-board'
import type { WorkBoardProps, WorkBoardQuestion } from './WorkBoard'

const NONE = '__none__'

export function ProjectTag({ label }: { label: string | null }): React.JSX.Element | null {
  return label ? (
    <span className="mr-1.5 inline-block max-w-28 truncate rounded bg-muted px-1.5 align-middle text-2xs text-muted-foreground">
      {label}
    </span>
  ) : null
}

export function DecisionCard({
  item,
  decision,
  props
}: {
  item: PersistantWorkBoardItem
  decision: PersistantWorkBoardItem['decisions'][number]
  props: WorkBoardProps
}): React.JSX.Element {
  const t = useTranslate()
  const [busy, setBusy] = useState<string | null>(null)
  return (
    <div className="mx-2 my-1 flex flex-col gap-1.5 rounded-md border border-border bg-card px-3 py-2">
      <div className="truncate text-2xs text-muted-foreground">
        <ProjectTag label={props.projectLabel(item.work.project)} />
        {item.work.title}
      </div>
      <div className="text-[13px] text-foreground">{decision.question}</div>
      <div className="flex flex-wrap gap-1.5">
        {decision.options.map((option, index) => (
          <Button
            key={option}
            size="xs"
            variant={index === 0 ? 'default' : 'outline'}
            disabled={busy !== null}
            onClick={async () => {
              setBusy(option)
              const ok = await props.onResolveDecision(decision.id, option)
              if (!ok) {
                setBusy(null)
              }
            }}
          >
            {option}
          </Button>
        ))}
        {props.canOpen(item) && (
          <Button size="xs" variant="ghost" onClick={() => props.onOpenWork(item)}>
            {t('workBoard.openChat', 'Open its chat')}
          </Button>
        )}
      </div>
    </div>
  )
}

export function QuestionCard({
  question,
  props
}: {
  question: WorkBoardQuestion
  props: WorkBoardProps
}): React.JSX.Element {
  const t = useTranslate()
  const asked = useRelativeTime(question.since, props.now)
  return (
    <div className="mx-2 my-1 flex flex-col gap-1.5 rounded-md border border-border bg-card px-3 py-2">
      <div className="flex items-baseline gap-2 text-2xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{question.title}</span>
        <span className="shrink-0 tabular-nums">
          {t('workBoard.askedAt', 'asked {{time}}', { time: asked })}
        </span>
      </div>
      <div className="line-clamp-3 text-[13px] text-foreground">{question.question}</div>
      <div>
        <Button size="xs" variant="outline" onClick={() => props.onOpenQuestion(question)}>
          <MessageSquare className="size-3" />
          {t('workBoard.answer', 'Answer in chat')}
        </Button>
      </div>
    </div>
  )
}

export function CreateForm({
  props,
  close
}: {
  props: WorkBoardProps
  close: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [title, setTitle] = useState(props.current?.title ?? '')
  const [objective, setObjective] = useState('')
  const [acceptance, setAcceptance] = useState('')
  const [authority, setAuthority] = useState('')
  const [project, setProject] = useState(NONE)
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="mx-2 mb-2 flex flex-col gap-2 rounded-md border border-border bg-card p-3"
      onSubmit={async (event) => {
        event.preventDefault()
        if (!title.trim()) {
          return
        }
        setBusy(true)
        const ok = await props.onCreate({
          title: title.trim(),
          project: project === NONE ? null : project,
          objective: objective.trim() || title.trim(),
          acceptance: acceptance.trim(),
          authority: authority.trim()
        })
        setBusy(false)
        if (ok) {
          close()
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          close()
        }
      }}
    >
      <Input
        autoFocus
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder={t('workBoard.titlePlaceholder', 'What is this work?')}
        aria-label={t('workBoard.title', 'Title')}
      />
      {props.projects.length > 0 && (
        <Select value={project} onValueChange={setProject}>
          <SelectTrigger size="sm" aria-label={t('workBoard.project', 'Project')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>{t('workBoard.noProject', 'No project')}</SelectItem>
            {props.projects.map((name) => (
              <SelectItem key={name} value={name}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <Input
        value={objective}
        onChange={(event) => setObjective(event.target.value)}
        placeholder={t('workBoard.objectivePlaceholder', 'What outcome do you want?')}
        aria-label={t('workBoard.objective', 'Objective')}
      />
      <Input
        value={acceptance}
        onChange={(event) => setAcceptance(event.target.value)}
        placeholder={t('workBoard.acceptancePlaceholder', 'How will we know it is done?')}
        aria-label={t('workBoard.acceptance', 'Acceptance')}
      />
      <Input
        value={authority}
        onChange={(event) => setAuthority(event.target.value)}
        placeholder={t('workBoard.authorityPlaceholder', 'What is the allowed scope?')}
        aria-label={t('workBoard.authority', 'Authority')}
      />
      <div className="flex justify-end gap-1.5">
        <Button type="button" size="xs" variant="ghost" onClick={close}>
          {t('workBoard.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="xs" disabled={busy || !title.trim()}>
          {t('workBoard.track', 'Track this chat')}
        </Button>
      </div>
    </form>
  )
}
