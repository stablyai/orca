// New bot's block for a proposed bot: a template's parts, or a suggestion's editable fields.
import type React from 'react'
import type { BotProposal } from '../../../../shared/bots/bot-proposal'
import type { BotTemplate, BotTemplateSkill } from '../../../../shared/bots/bot-templates'
import { NewBotTemplateParts } from './NewBotTemplateParts'
import { NewBotProposalFields, type NewBotProposalDraft } from './NewBotProposalFields'

export function NewBotProposalSection({
  template,
  templatePackages,
  hostLabel,
  kept,
  onKeptChange,
  proposal,
  draft,
  onDraftChange
}: {
  template: BotTemplate | null
  templatePackages: boolean
  hostLabel?: string
  kept: ReadonlySet<BotTemplateSkill>
  onKeptChange: (kept: ReadonlySet<BotTemplateSkill>) => void
  proposal: BotProposal | undefined
  draft: NewBotProposalDraft
  onDraftChange: (fields: NewBotProposalDraft) => void
}): React.JSX.Element | null {
  if (template) {
    return (
      <NewBotTemplateParts
        template={template}
        packages={templatePackages}
        hostLabel={hostLabel}
        kept={kept}
        onKeptChange={(skill, on) => {
          const next = new Set(kept)
          if (on) {
            next.add(skill)
          } else {
            next.delete(skill)
          }
          onKeptChange(next)
        }}
      />
    )
  }
  if (!proposal) {
    return null
  }
  return (
    <div className="border-t border-border pt-4">
      <NewBotProposalFields draft={draft} worktrees={proposal.worktrees} onChange={onDraftChange} />
    </div>
  )
}
