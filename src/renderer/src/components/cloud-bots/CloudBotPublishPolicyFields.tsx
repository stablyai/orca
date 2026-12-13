// How a cloud bot's finished work reaches GitHub (DESIGN 7): it opens the PR itself by default, can
// wait for an approval in Orca, and can merge once GitHub's own required checks pass.
import React from 'react'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { showApprovalToggle, type CloudBotPublishDraft } from './cloud-bot-publish-policy'
import { MergeMethod } from '../../../../shared/cloud-bots/cloud-bots-policy-wire'

/** Why "Merge when checks pass" can't be turned on, as setup's `merge_policy` step said. */
export type CloudBotMergeBlock = { reason: string } | null

export function cloudBotPublishSummary(draft: CloudBotPublishDraft, t: Translate): string {
  const opens = draft.approval
    ? t('cloudBots.publish.summaryApproval', 'Opens a PR after approval in Orca')
    : draft.merge
      ? t('cloudBots.publish.summaryMerge', 'Opens a PR and merges when checks pass')
      : draft.draft
        ? t('cloudBots.publish.summaryDraft', 'Opens a draft PR')
        : t('cloudBots.publish.summaryReady', 'Opens a PR ready for review')
  return opens
}

function ToggleRow({
  id,
  title,
  detail,
  checked,
  disabled,
  onCheckedChange
}: {
  id: string
  title: string
  detail?: string | null
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
}): React.JSX.Element {
  return (
    <div className="flex items-start gap-3">
      <span className="min-w-0 flex-1 space-y-0.5">
        <Label htmlFor={id}>{title}</Label>
        {detail ? <span className="block text-xs text-muted-foreground">{detail}</span> : null}
      </span>
      <Switch
        id={id}
        className="mt-0.5"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  )
}

export function CloudBotPublishPolicyFields({
  value,
  onChange,
  baseBranch,
  mergeBlock,
  disabled,
  savedApproval = false,
  creating = false
}: {
  value: CloudBotPublishDraft
  onChange: (next: CloudBotPublishDraft) => void
  /** The branch PRs target, named in the merge rule. */
  baseBranch: string
  mergeBlock?: CloudBotMergeBlock
  disabled?: boolean
  /** The saved policy's approval_required: the toggle shows at launch only when it's on. */
  savedApproval?: boolean
  /**
   * New bot: merging is opt-in, and the standing merge can only be turned on once the bot exists (it
   * needs a GitHub admin of the repo and a passing merge check), so its switch waits for settings.
   */
  creating?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const set = (patch: Partial<CloudBotPublishDraft>): void => onChange({ ...value, ...patch })
  const mergeDetail = mergeBlock
    ? mergeBlock.reason
    : creating
      ? t(
          'cloudBots.publish.mergeAfterCreate',
          'Turn this on in the bot’s settings once it exists. It needs a GitHub admin of the repository.'
        )
      : t(
          'cloudBots.publish.mergeDetail2',
          'Orca merges once {{branch}}’s required checks and reviews pass. Changes to workflow or policy files always wait for a person.',
          { branch: baseBranch || 'the base branch' }
        )
  return (
    <fieldset disabled={disabled} className="space-y-3">
      {showApprovalToggle(savedApproval) ? (
        <ToggleRow
          id="cloud-bot-publish-approval"
          title={t('cloudBots.publish.approval', 'Ask for approval before opening a PR')}
          detail={t(
            'cloudBots.publish.approvalDetail',
            'Off: the bot opens the PR itself when its work is done.'
          )}
          checked={value.approval}
          onCheckedChange={(approval) => set({ approval })}
        />
      ) : null}
      <ToggleRow
        id="cloud-bot-publish-draft"
        title={t('cloudBots.publish.draft', 'Open as a draft')}
        detail={
          value.merge
            ? t(
                'cloudBots.publish.draftMerge',
                'PRs that merge on their own open ready for review.'
              )
            : null
        }
        checked={value.draft && !value.merge}
        disabled={value.merge}
        onCheckedChange={(draft) => set({ draft })}
      />
      <ToggleRow
        id="cloud-bot-publish-merge"
        title={t('cloudBots.publish.merge', 'Merge when checks pass')}
        detail={mergeDetail}
        checked={value.merge}
        disabled={(creating || Boolean(mergeBlock)) && !value.merge}
        onCheckedChange={(merge) => set({ merge })}
      />
      {value.merge ? (
        <div className="flex items-center justify-between gap-3 pl-0">
          <Label htmlFor="cloud-bot-merge-method">
            {t('cloudBots.publish.mergeMethod', 'Merge method')}
          </Label>
          <Select
            value={value.mergeMethod}
            onValueChange={(next) => {
              const mergeMethod = MergeMethod.safeParse(next)
              if (mergeMethod.success) {
                set({ mergeMethod: mergeMethod.data })
              }
            }}
          >
            <SelectTrigger id="cloud-bot-merge-method" size="sm" className="w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="squash">{t('cloudBots.publish.squash', 'Squash')}</SelectItem>
              <SelectItem value="merge">
                {t('cloudBots.publish.mergeCommit', 'Merge commit')}
              </SelectItem>
              <SelectItem value="rebase">{t('cloudBots.publish.rebase', 'Rebase')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <ToggleRow
        id="cloud-bot-publish-chat-merges"
        title={t('cloudBots.publish.chatMerges', 'Teammates can ask it to merge')}
        detail={t(
          'cloudBots.publish.chatMergesDetail',
          'Someone with the Merge permission can ask for a merge in the thread.'
        )}
        checked={value.chatMerges}
        onCheckedChange={(chatMerges) => set({ chatMerges })}
      />
      {value.merge || value.chatMerges ? (
        <p className="text-2xs text-muted-foreground">
          {t(
            'cloudBots.publish.mergePermissionHint',
            'Merging needs the Orca GitHub App to read this repository’s branch rules (“Administration: read”). Until it can, the bot opens pull requests and merging stays off.'
          )}
        </p>
      ) : null}
    </fieldset>
  )
}
