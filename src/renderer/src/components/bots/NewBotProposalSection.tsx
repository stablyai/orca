// New bot's block for a proposed bot: what it takes over, then a template's parts or a suggestion's
// editable fields.
import type React from 'react'
import type { BotProposal } from '../../../../shared/bots/bot-proposal'
import type { BotTemplate, BotTemplateSkill } from '../../../../shared/bots/bot-templates'
import { NewBotTemplateParts } from './NewBotTemplateParts'
import {
  NewBotProposalFields,
  NewBotTakesOver,
  type NewBotProposalDraft
} from './NewBotProposalFields'

export function NewBotProposalSection({
  template,
  templatePackages,
  hostLabel,
  kept,
  onKeptChange,
  proposal,
  offer,
  draft,
  onDraftChange
}: {
  template: BotTemplate | null
  templatePackages: boolean
  hostLabel?: string
  kept: ReadonlySet<BotTemplateSkill>
  onKeptChange: (kept: ReadonlySet<BotTemplateSkill>) => void
  proposal: BotProposal | undefined
  /** The offer's split: worktrees that stay behind on another computer, and those that come along. */
  offer: { omitted: BotProposal['worktrees']; worktrees: BotProposal['worktrees'] }
  draft: NewBotProposalDraft
  onDraftChange: (fields: NewBotProposalDraft) => void
}): React.JSX.Element {
  return (
    <>
      <NewBotTakesOver worktrees={offer.omitted} staysBehind />
      {template ? <NewBotTakesOver worktrees={offer.worktrees} /> : null}
      {template ? (
        <NewBotTemplateParts
          template={template}
          packages={templatePackages}
          hostLabel={hostLabel}
          kept={kept}
          onKeptChange={(skill, on) =>
            onKeptChange(new Set(on ? [...kept, skill] : [...kept].filter((s) => s !== skill)))
          }
        />
      ) : proposal ? (
        <div className="border-t border-border pt-4">
          <NewBotProposalFields
            draft={draft}
            worktrees={offer.worktrees}
            onChange={onDraftChange}
          />
        </div>
      ) : null}
    </>
  )
}
