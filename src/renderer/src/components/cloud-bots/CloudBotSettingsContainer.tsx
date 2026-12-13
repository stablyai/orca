// A cloud bot's Settings tab, live: its policy and login from the server, setup checks re-read
// until they settle, and saves bound to the policy revision they were made against.
import React, { useState } from 'react'
import { toast } from 'sonner'
import { InlineError } from '@/components/ui/inline-error'
import { Skeleton } from '@/components/ui/skeleton'
import { useTranslate } from '@/i18n/use-translate'
import type * as z from 'zod'
import type {
  GetBotResponse,
  GetSetupChecksResponse
} from '../../../../shared/cloud-bots/cloud-bots-wire'

import { cloudBotsFailureCopy } from './cloud-bots-call'
import { CloudBotSettingsPanel } from './CloudBotSettingsPanel'
import { CloudBotSlackMount } from './CloudBotSlackSection'
import { cloudBotStateFailureCopy, isStalePolicyRev } from './cloud-bot-status'
import { cloudBotLoginProvider, cloudBotPolicyLoginAgent } from './cloud-bot-login-provider'
import { publishDraftOf, publishPolicyInput } from './cloud-bot-publish-policy'
import { policyInputFrom } from './cloud-bot-policy-edit'
import { useCloudBotActionRunner } from './use-cloud-bot-run-actions'
import { useCloudBotsQuery, type CloudBotsQuery } from './use-cloud-bots-query'

type SetupChecks = z.infer<typeof GetSetupChecksResponse>

const CHECKS_POLL_MS = 2_000

export function CloudBotSettingsContainer({
  bot,
  meUserId,
  initialCheckId,
  initialSection
}: {
  bot: CloudBotsQuery<z.infer<typeof GetBotResponse>>
  meUserId: string | null
  initialCheckId?: string
  /** Scrolls to this section once Settings opens (from a Needs-you item). */
  initialSection?: 'slack'
}): React.JSX.Element {
  const t = useTranslate()
  const [checkId, setCheckId] = useState(initialCheckId ?? null)
  const botId = bot.state === 'ready' ? bot.value.bot.botId : null
  const checks = useCloudBotsQuery(
    'getSetupChecks',
    botId && checkId ? { botId, checkId } : null,
    (value) => (value.state === 'running' ? CHECKS_POLL_MS : undefined)
  )
  const runner = useCloudBotActionRunner(bot.reload)
  const v = 1 as const
  if (bot.state === 'loading') {
    return (
      <div className="space-y-3">
        <Skeleton className="h-16 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }
  if (bot.state === 'error') {
    return (
      <InlineError
        title={t('cloudBots.settings.loadFailed', 'Couldn’t load this bot.')}
        detail={cloudBotsFailureCopy(bot.failure, t)}
        retryLabel={t('cloudBots.retry', 'Retry')}
        onRetry={bot.reload}
      />
    )
  }
  const value = bot.value
  const id = value.bot.botId
  const rerun = (steps?: Exclude<SetupChecks['steps'][number]['id'], 'unknown'>[]): void => {
    void runner
      .run('checks', 'startSetupChecks', (requestId) => ({
        botId: id,
        body: { v, requestId, ...(steps?.length ? { steps } : {}) }
      }))
      .then((result) => (result.ok ? setCheckId(result.value.checkId) : undefined))
  }
  const configure = value.me.capabilities.includes('configure')
  // Opting in and invitations must name the bot's own login agent (the server checks it).
  const loginAgent = cloudBotPolicyLoginAgent(value.policy)
  // Turning on runs the connector's checks against the revision this page read; a stale one
  // re-reads the bot (the runner reloads after every call) and says so.
  const setState = (state: 'enabled' | 'paused'): void => {
    void runner
      .run(
        'state',
        'patchBot',
        (requestId) => ({
          botId: id,
          body: { v, requestId, expectedPolicyRev: value.bot.activePolicyRev, state }
        }),
        { quiet: true }
      )
      .then((result) => {
        if (!result.ok) {
          const provider = cloudBotLoginProvider(loginAgent)
          const copy = cloudBotStateFailureCopy(result.error, provider, t)
          if (isStalePolicyRev(result.error)) {
            toast.info(copy)
          } else {
            toast.error(copy)
          }
        }
      })
  }
  return (
    <CloudBotSettingsPanel
      bot={value}
      meUserId={meUserId}
      checks={checks.state === 'ready' ? checks.value : null}
      rerunning={runner.pending.has('checks')}
      onRerunChecks={rerun}
      status={
        configure
          ? {
              busy: runner.pending.has('state'),
              enable: () => setState('enabled'),
              pause: () => setState('paused')
            }
          : undefined
      }
      {...(initialSection ? { focusSection: initialSection } : {})}
      sharing={
        configure
          ? {
              saving: runner.pending.has('grants'),
              // Against the etag this page read: a set changed meanwhile is refused, and the
              // runner re-reads the bot either way.
              put: async (grants) => {
                const result = await runner.run('grants', 'putGrants', (requestId) => ({
                  botId: id,
                  body: { v, requestId, expectedEtag: value.grantsEtag, grants }
                }))
                return result.ok
              }
            }
          : undefined
      }
      secretGrants={
        configure
          ? {
              saving: runner.pending.has('secretGrants'),
              // A new policy revision with only the grants changed, against the revision read.
              save: (names) =>
                void runner.run('secretGrants', 'patchBot', (requestId) => ({
                  botId: id,
                  body: {
                    v,
                    requestId,
                    expectedPolicyRev: value.bot.activePolicyRev,
                    policy: policyInputFrom(
                      value.policy,
                      publishPolicyInput(
                        publishDraftOf(value.policy.publish),
                        value.policy.repo.baseBranch
                      ),
                      { secretGrants: names }
                    )
                  }
                }))
            }
          : undefined
      }
      mcpServers={
        configure
          ? {
              saving: runner.pending.has('mcpServers'),
              // A new policy revision with only the team MCP servers changed, against the revision read.
              save: (ids) =>
                void runner.run('mcpServers', 'patchBot', (requestId) => ({
                  botId: id,
                  body: {
                    v,
                    requestId,
                    expectedPolicyRev: value.bot.activePolicyRev,
                    policy: policyInputFrom(
                      value.policy,
                      publishPolicyInput(
                        publishDraftOf(value.policy.publish),
                        value.policy.repo.baseBranch
                      ),
                      { mcpServerIds: ids }
                    )
                  }
                }))
            }
          : undefined
      }
      slack={
        configure ? (
          <CloudBotSlackMount botId={id} routes={value.routes} reloadBot={bot.reload} />
        ) : null
      }
      onSavePublish={async (draft) => {
        const result = await runner.run('publish', 'patchBot', (requestId) => ({
          botId: id,
          body: {
            v,
            requestId,
            expectedPolicyRev: value.bot.activePolicyRev,
            policy: policyInputFrom(
              value.policy,
              publishPolicyInput(draft, value.policy.repo.baseBranch)
            )
          }
        }))
        // Merge on needs the base branch's rules checked again (`merge_policy`).
        if (result.ok && draft.merge) {
          rerun(['merge_policy'])
        }
        return result.ok
      }}
      login={{
        busy: runner.pending.has('login'),
        useMine: () =>
          void runner.run('login', 'putAgentLogin', (requestId) => ({
            botId: id,
            body: { v, requestId, agent: loginAgent }
          })),
        designate: value.me.capabilities.includes('configure')
          ? (member) =>
              void runner
                .run('login', 'designateAgentLogin', (requestId) => ({
                  botId: id,
                  body: { v, requestId, userId: member.userId, agent: loginAgent }
                }))
                .then((result) =>
                  result.ok
                    ? toast.success(
                        t(
                          'cloudBots.login.asked',
                          'Asked {{name}} to run this bot on their {{provider}} login.',
                          {
                            name: member.name,
                            provider: cloudBotLoginProvider(loginAgent)
                          }
                        )
                      )
                    : undefined
                )
          : undefined,
        withdraw: () =>
          void runner.run('login', 'withdrawAgentLogin', (requestId) => ({
            botId: id,
            body: { v, requestId }
          }))
      }}
    />
  )
}
