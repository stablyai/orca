// New bot's fields for a proposed bot (a template, a suggestion, a bot's card): what it watches, does
// and reports, and the workspaces it takes over.
import { useId } from 'react'
import { GitBranch } from 'lucide-react'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { BotProposal } from '../../../../shared/bots/bot-proposal'

export type NewBotProposalDraft = Pick<BotProposal, 'watches' | 'does' | 'reports'>

export function NewBotProposalFields({
  draft,
  worktrees,
  onChange
}: {
  draft: NewBotProposalDraft
  worktrees: BotProposal['worktrees']
  onChange: (draft: NewBotProposalDraft) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const field = (key: keyof NewBotProposalDraft, label: string) => (
    <div className="space-y-1">
      <Label variant="settings" htmlFor={`${id}-${key}`}>
        {label}
      </Label>
      <Textarea
        id={`${id}-${key}`}
        className="block min-h-9 resize-none [field-sizing:content]"
        rows={1}
        value={draft[key] ?? ''}
        onChange={(event) => onChange({ ...draft, [key]: event.target.value })}
      />
    </div>
  )
  return (
    <div className="space-y-4">
      {field('watches', t('bots.new.watches', 'Watches'))}
      {field('does', t('bots.new.does', 'Does'))}
      {field('reports', t('bots.new.reports', 'Reports'))}
      <NewBotTakesOver worktrees={worktrees} />
    </div>
  )
}

/** The workspaces a proposed bot takes over, template or not; or, made on another host, leaves behind. */
export function NewBotTakesOver({
  worktrees,
  staysBehind
}: {
  worktrees: BotProposal['worktrees']
  staysBehind?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!worktrees?.length) {
    return null
  }
  return (
    <div className="space-y-1.5">
      <p className="text-xs text-muted-foreground">
        {staysBehind
          ? t('bots.new.staysBehind', 'Stay on the proposing host')
          : t('bots.new.takesOver', 'Takes over')}
      </p>
      <ul className="flex flex-wrap gap-1.5">
        {worktrees.map((entry) => (
          <li
            key={entry.id}
            className="flex min-w-0 items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-foreground"
          >
            <GitBranch className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{entry.name}</span>
          </li>
        ))}
      </ul>
      {staysBehind ? null : (
        <p className="text-xs text-muted-foreground">
          {t('bots.new.agentsKeepRunning', 'Their agents keep running.')}
        </p>
      )}
    </div>
  )
}
