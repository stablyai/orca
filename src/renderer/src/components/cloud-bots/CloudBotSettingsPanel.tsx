// A cloud bot's settings: where it runs, whose Claude login it uses, how its PRs open and merge,
// its setup checks, and who can approve. Editable only with `configure`, as the server decided.
import React, { useState } from 'react'
import { Cloud, GitBranch, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type * as z from 'zod'
import type {
  GetBotResponse,
  GetSetupChecksResponse
} from '../../../../shared/cloud-bots/cloud-bots-wire'
import { SettingsInsetGroup, SettingsInsetRow } from '../bots/settings-view/BotSettingsRows'
import { CloudBotAgentLoginRow, type CloudBotAgentLoginHandlers } from './CloudBotAgentLoginRow'
import { CloudBotPublishPolicyFields, type CloudBotMergeBlock } from './CloudBotPublishPolicyFields'
import { CloudBotSetupChecks } from './CloudBotSetupChecks'
import { publishDraftOf, type CloudBotPublishDraft } from './cloud-bot-publish-policy'

type Bot = z.infer<typeof GetBotResponse>
type SetupChecks = z.infer<typeof GetSetupChecksResponse>

function mergeBlockOf(checks: SetupChecks | null): CloudBotMergeBlock {
  const step = checks?.steps.find((entry) => entry.id === 'merge_policy')
  return step?.state === 'failed' ? { reason: step.fixHint ?? step.output ?? '' } : null
}

function samePublish(a: CloudBotPublishDraft, b: CloudBotPublishDraft): boolean {
  return (
    a.approval === b.approval &&
    a.draft === b.draft &&
    a.merge === b.merge &&
    a.mergeMethod === b.mergeMethod &&
    a.requireDifferentApprover === b.requireDifferentApprover
  )
}

export function CloudBotSettingsPanel({
  bot,
  meUserId,
  checks,
  onRerunChecks,
  rerunning,
  onSavePublish,
  login
}: {
  bot: Bot
  meUserId: string | null
  checks: SetupChecks | null
  onRerunChecks?: (steps: SetupChecks['steps'][number]['id'][]) => void
  rerunning?: boolean
  /** Resolves true once saved; the panel then shows the saved policy. */
  onSavePublish?: (draft: CloudBotPublishDraft) => Promise<boolean>
  login: CloudBotAgentLoginHandlers
}): React.JSX.Element {
  const t = useTranslate()
  const configure = bot.me.capabilities.includes('configure')
  const saved = publishDraftOf(bot.policy.publish)
  const [edit, setEdit] = useState<CloudBotPublishDraft>(saved)
  const [saving, setSaving] = useState(false)
  const dirty = !samePublish(edit, saved)
  const { policy, review } = bot
  return (
    <div className="space-y-5">
      <SettingsInsetGroup title={t('cloudBots.settings.runsOn', 'Runs on')}>
        <SettingsInsetRow
          icon={<Cloud />}
          title="Orca Cloud"
          detail={t(
            'cloudBots.settings.runsOnDetail',
            'Its own machine, while your computer is off'
          )}
        />
        <SettingsInsetRow
          icon={<GitBranch />}
          title={policy.repo.fullName}
          detail={t('cloudBots.settings.repoDetail', 'PRs into {{branch}}', {
            branch: policy.repo.baseBranch
          })}
        />
      </SettingsInsetGroup>
      {bot.agentLogin ? (
        <SettingsInsetGroup title={t('cloudBots.settings.login', 'Agent login')}>
          <CloudBotAgentLoginRow agentLogin={bot.agentLogin} meUserId={meUserId} handlers={login} />
        </SettingsInsetGroup>
      ) : null}
      <SettingsInsetGroup title={t('cloudBots.new.pullRequests', 'Pull requests')}>
        <div className="space-y-3 px-3 py-3">
          <CloudBotPublishPolicyFields
            value={edit}
            onChange={setEdit}
            baseBranch={policy.repo.baseBranch}
            mergeBlock={mergeBlockOf(checks)}
            disabled={!configure || saving}
          />
          {configure && dirty && onSavePublish ? (
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={saving}
                onClick={() => setEdit(saved)}
              >
                {t('cloudBots.settings.discard', 'Discard')}
              </Button>
              <Button
                type="button"
                size="xs"
                disabled={saving}
                onClick={() => {
                  setSaving(true)
                  void onSavePublish(edit).finally(() => setSaving(false))
                }}
              >
                {t('cloudBots.settings.save', 'Save')}
              </Button>
            </div>
          ) : null}
        </div>
      </SettingsInsetGroup>
      {checks ? (
        <SettingsInsetGroup title={t('cloudBots.settings.checks', 'Setup checks')}>
          <div className="px-3 py-3">
            <CloudBotSetupChecks
              checks={checks}
              onRerun={configure ? onRerunChecks : undefined}
              rerunning={rerunning}
            />
          </div>
        </SettingsInsetGroup>
      ) : null}
      {edit.approval || edit.requireDifferentApprover ? (
        <SettingsInsetGroup title={t('cloudBots.settings.approvers', 'Who can approve')}>
          <SettingsInsetRow
            icon={<Users />}
            title={
              review.independentApprovers.length
                ? review.independentApprovers.map((approver) => approver.name).join(', ')
                : t('cloudBots.settings.noApprovers', 'No one yet')
            }
            detail={
              review.state === 'no_reviewer'
                ? t(
                    'cloudBots.settings.noReviewer',
                    'Give a teammate who doesn’t ask this bot for work the Approve permission.'
                  )
                : review.optout
                  ? t('cloudBots.settings.optout', 'Self-reviewed (team setting): {{reason}}', {
                      reason: review.optout.reason
                    })
                  : undefined
            }
            wrapDetail
          />
        </SettingsInsetGroup>
      ) : null}
    </div>
  )
}
