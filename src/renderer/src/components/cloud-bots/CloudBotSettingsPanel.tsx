// A cloud bot's settings: where it runs, whose Claude login it uses, how its PRs open and merge,
// and its setup checks. Editable only with `configure`, as the server decided.
import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type * as z from 'zod'
import type {
  GetBotResponse,
  GetSetupChecksResponse,
  GrantInput
} from '../../../../shared/cloud-bots/cloud-bots-wire'
import { SettingsInsetGroup } from '../bots/settings-view/BotSettingsRows'
import { CloudBotAgentLoginRow, type CloudBotAgentLoginHandlers } from './CloudBotAgentLoginRow'
import { CloudBotPublishPolicyFields, type CloudBotMergeBlock } from './CloudBotPublishPolicyFields'
import { CloudBotSetupChecks } from './CloudBotSetupChecks'
import {
  CloudBotPlacementGroup,
  CloudBotReachGroup,
  CloudBotResourcesGroup
} from './CloudBotTeamAccess'
import { CloudBotWhoCanGroup } from './CloudBotWhoCanGroup'
import { CloudBotShareCopyGroup } from './CloudBotShareCopyGroup'
import {
  publishDraftOf,
  samePublishDraft,
  type CloudBotPublishDraft
} from './cloud-bot-publish-policy'

type Bot = z.infer<typeof GetBotResponse>
type SetupChecks = z.infer<typeof GetSetupChecksResponse>

function mergeBlockOf(checks: SetupChecks | null): CloudBotMergeBlock {
  const step = checks?.steps.find((entry) => entry.id === 'merge_policy')
  return step?.state === 'failed' ? { reason: step.fixHint ?? step.output ?? '' } : null
}

export function CloudBotSettingsPanel({
  bot,
  meUserId,
  checks,
  onRerunChecks,
  rerunning,
  onSavePublish,
  login,
  onPutGrants,
  grantsPending
}: {
  bot: Bot
  meUserId: string | null
  checks: SetupChecks | null
  onRerunChecks?: (steps: Exclude<SetupChecks['steps'][number]['id'], 'unknown'>[]) => void
  rerunning?: boolean
  /** Resolves true once saved; the panel then shows the saved policy. */
  onSavePublish?: (draft: CloudBotPublishDraft) => Promise<boolean>
  login: CloudBotAgentLoginHandlers
  /** Replaces the bot's grants (`configure`), keyed for its pending state. */
  onPutGrants?: (grants: GrantInput[], key: string) => void
  grantsPending?: ReadonlySet<string>
}): React.JSX.Element {
  const t = useTranslate()
  const configure = bot.me.capabilities.includes('configure')
  const saved = publishDraftOf(bot.policy.publish)
  const [edit, setEdit] = useState<CloudBotPublishDraft>(saved)
  const [saving, setSaving] = useState(false)
  const dirty = !samePublishDraft(edit, saved)
  const { policy } = bot
  return (
    <div className="space-y-5">
      <CloudBotPlacementGroup bot={bot} />
      {bot.agentLogin ? (
        <SettingsInsetGroup title={t('cloudBots.settings.login', 'Agent login')}>
          <CloudBotAgentLoginRow agentLogin={bot.agentLogin} meUserId={meUserId} handlers={login} />
        </SettingsInsetGroup>
      ) : null}
      <CloudBotResourcesGroup bot={bot} />
      <CloudBotReachGroup bot={bot} />
      <CloudBotWhoCanGroup bot={bot} onPutGrants={onPutGrants} pending={grantsPending} />
      <CloudBotShareCopyGroup bot={bot} />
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
    </div>
  )
}
