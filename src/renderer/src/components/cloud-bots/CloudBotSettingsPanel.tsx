// A cloud bot's settings: where it runs, whose Claude login it uses, its schedules, how its PRs
// open and merge, and its setup checks. Editable only with `configure`, as the server decided.
import React, { useEffect, useRef, useState } from 'react'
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
import { CloudBotProjectSecretsGroup } from './CloudBotProjectSecretsGroup'
import { CloudBotMcpServersGroup } from './CloudBotMcpServersGroup'
import { CloudBotSchedulesGroup } from './CloudBotSchedulesGroup'
import { CloudBotSetupChecks } from './CloudBotSetupChecks'
import { CloudBotSharingGroup } from './CloudBotSharingGroup'
import {
  CloudBotPlacementGroup,
  CloudBotReachGroup,
  CloudBotResourcesGroup
} from './CloudBotTeamAccess'
import { CloudBotStatusGroup, type CloudBotStatusHandlers } from './CloudBotStatusGroup'
import { cloudBotPolicyLoginAgent } from './cloud-bot-login-provider'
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
  status,
  slack,
  sharing,
  secretGrants,
  mcpServers,
  focusSection
}: {
  bot: Bot
  meUserId: string | null
  checks: SetupChecks | null
  onRerunChecks?: (steps: Exclude<SetupChecks['steps'][number]['id'], 'unknown'>[]) => void
  rerunning?: boolean
  /** Resolves true once saved; the panel then shows the saved policy. */
  onSavePublish?: (draft: CloudBotPublishDraft) => Promise<boolean>
  login: CloudBotAgentLoginHandlers
  /** Turn on and Pause, for a caller who may configure the bot. */
  status?: CloudBotStatusHandlers
  /** The bot's Slack section, for a caller who may configure it. */
  slack?: React.ReactNode
  /** Who can use the bot: saves its grants, for a caller who may configure it. */
  sharing?: { put: (grants: GrantInput[]) => Promise<boolean>; saving: boolean }
  /** Which project secrets its workers get: saves the policy's grant list (D5). */
  secretGrants?: { save: (names: string[]) => void; saving: boolean }
  /** Which team MCP servers its workers may call: saves the policy's selection (D7). */
  mcpServers?: { save: (ids: string[]) => void; saving: boolean }
  /** Scrolls this section into view on open (a Needs-you item's deep link). */
  focusSection?: 'slack'
}): React.JSX.Element {
  const t = useTranslate()
  const slackRef = useRef<HTMLDivElement>(null)
  const hasSlack = Boolean(slack)
  useEffect(() => {
    if (focusSection === 'slack' && hasSlack) {
      slackRef.current?.scrollIntoView({ block: 'start' })
    }
  }, [focusSection, hasSlack])
  const configure = bot.me.capabilities.includes('configure')
  const saved = publishDraftOf(bot.policy.publish)
  const [edit, setEdit] = useState<CloudBotPublishDraft>(saved)
  const [saving, setSaving] = useState(false)
  const dirty = !samePublishDraft(edit, saved)
  const { policy } = bot
  return (
    <div className="space-y-5">
      <CloudBotStatusGroup
        bot={bot.bot}
        agent={cloudBotPolicyLoginAgent(bot.policy)}
        handlers={status ?? { busy: false }}
      />
      <CloudBotPlacementGroup bot={bot} />
      <CloudBotProjectSecretsGroup
        policy={policy}
        canEdit={configure}
        saving={secretGrants?.saving ?? false}
        {...(secretGrants ? { onSave: secretGrants.save } : {})}
      />
      <CloudBotMcpServersGroup
        policy={policy}
        canEdit={configure}
        saving={mcpServers?.saving ?? false}
        {...(mcpServers ? { onSave: mcpServers.save } : {})}
      />
      <CloudBotSharingGroup
        bot={bot}
        {...(sharing ? { onPutGrants: sharing.put, saving: sharing.saving } : {})}
      />
      {bot.agentLogin ? (
        <SettingsInsetGroup title={t('cloudBots.settings.login', 'Agent login')}>
          <CloudBotAgentLoginRow
            agentLogin={bot.agentLogin}
            agent={cloudBotPolicyLoginAgent(bot.policy)}
            meUserId={meUserId}
            handlers={login}
          />
        </SettingsInsetGroup>
      ) : null}
      <CloudBotSchedulesGroup bot={bot} />
      <CloudBotResourcesGroup bot={bot} />
      <CloudBotReachGroup bot={bot} />
      <SettingsInsetGroup title={t('cloudBots.new.pullRequests', 'Pull requests')}>
        <div className="space-y-3 px-3 py-3">
          <CloudBotPublishPolicyFields
            value={edit}
            onChange={setEdit}
            baseBranch={policy.repo.baseBranch}
            mergeBlock={mergeBlockOf(checks)}
            disabled={!configure || saving}
            savedApproval={saved.approval}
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
      {slack ? <div ref={slackRef}>{slack}</div> : null}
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
