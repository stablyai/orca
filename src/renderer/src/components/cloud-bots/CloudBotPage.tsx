// A cloud bot's page over the workspace: ask it, follow its runs, answer what it needs, and its
// settings. With no bot it lists the team's cloud bots. One open at a time, like Bot templates.
import React, { useState } from 'react'
import { toast } from 'sonner'
import { Cloud } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { InlineError } from '@/components/ui/inline-error'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { cloudBotsCall, cloudBotsFailureCopy, mutation } from './cloud-bots-call'
import {
  closeCloudBotPage,
  openCloudBotPage,
  type CloudBotPageRequest,
  type CloudBotPageView
} from './cloud-bot-page-open'
import { CloudBotAskComposer } from './CloudBotAskComposer'
import { cloudBotHarnessLabel } from './CloudBotAgentField'
import { CloudBotOrgSettings } from './CloudBotOrgSettings'
import { CloudBotNeedsYouList } from './CloudBotNeedsYouList'
import { CloudBotRunContainer } from './CloudBotRunContainer'
import { CloudBotRunsList } from './CloudBotRunsList'
import { CloudBotSettingsContainer } from './CloudBotSettingsContainer'
import { useCloudBotNeedsYou } from './use-cloud-bot-needs-you'
import { useCloudBotsQuery } from './use-cloud-bots-query'
import { cloudBotLoginProvider, cloudBotPolicyLoginAgent } from './cloud-bot-login-provider'

const LIST_POLL_MS = 15_000
const HIDDEN_PAUSE = { pauseWhileHidden: true }

function useMeUserId(): string | null {
  return useAppStore((state) => state.orcaProfileAuthStatus?.cloud?.userId ?? null)
}

export function CloudBotPage({ request }: { request: CloudBotPageRequest }): React.JSX.Element {
  const t = useTranslate()
  const [view, setView] = useState<CloudBotPageView>(request.view)
  const [runId, setRunId] = useState<string | null>(request.runId ?? null)
  const meUserId = useMeUserId()
  const botId = request.botId
  const bot = useCloudBotsQuery('getBot', botId ? { botId } : null)
  const bots = useCloudBotsQuery('listBots', botId ? null : {}, LIST_POLL_MS, HIDDEN_PAUSE)
  const runs = useCloudBotsQuery(
    'listRuns',
    botId ? { botId, limit: 50 } : null,
    LIST_POLL_MS,
    HIDDEN_PAUSE
  )
  const needsYou = useCloudBotsQuery('needsYou', {}, LIST_POLL_MS, HIDDEN_PAUSE)
  const needs = useCloudBotNeedsYou(() => {
    needsYou.reload()
    runs.reload()
  })
  const name =
    bot.state === 'ready' ? bot.value.bot.name : t('cloudBots.page.title', 'Orca Cloud bots')
  const items =
    needsYou.state === 'ready'
      ? needsYou.value.items.filter((item) => !botId || item.botId === botId)
      : []
  const paused =
    bot.state === 'ready' && bot.value.bot.state !== 'enabled'
      ? bot.value.bot.pauseReason === 'agent_login_needed'
        ? t(
            'cloudBots.ask.needsLoginAgent',
            'Paused until a member lets it use their {{provider}} login.',
            { provider: cloudBotLoginProvider(cloudBotPolicyLoginAgent(bot.value.policy)) }
          )
        : bot.value.bot.pauseReason === 'setup_required'
          ? t('cloudBots.ask.setupRequired', 'Finish its setup checks in Settings to use this bot.')
          : t('cloudBots.ask.paused', 'This bot is paused.')
      : null
  // The connector answers 403 capability_required at Send; say so before anyone types.
  const cannotAsk =
    bot.state === 'ready' && !bot.value.me.capabilities.includes('ask')
      ? t(
          'cloudBots.ask.noAccess',
          'You can see this bot but not ask it. A team admin can add you under its Settings › Teammates.'
        )
      : null
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeCloudBotPage())}>
      <DialogContent
        showCloseButton
        onOpenAutoFocus={(event) => {
          // The ask box when there is one, not Radix's first tabbable (the Runs tab).
          const target = event.currentTarget
          if (target instanceof HTMLElement) {
            event.preventDefault()
            target.querySelector<HTMLElement>('[data-cloud-bot-autofocus]')?.focus()
          }
        }}
        className="flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] flex-col overflow-hidden sm:max-w-2xl"
      >
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <Cloud aria-hidden className="size-4 text-muted-foreground" />
              <span className="min-w-0 truncate">{name}</span>
            </span>
          </DialogTitle>
          <DialogDescription>
            {bot.state === 'ready'
              ? t(
                  'cloudBots.page.descriptionHarness',
                  'Works in {{repo}} on Orca Cloud with {{agent}}',
                  {
                    repo: bot.value.policy.repo.fullName,
                    agent: cloudBotHarnessLabel(bot.value.policy.harness.agent)
                  }
                )
              : t(
                  'cloudBots.page.listDescription',
                  'Bots that run on Orca Cloud while your computer is off'
                )}
          </DialogDescription>
        </DialogHeader>
        {botId ? (
          <Tabs
            value={view}
            onValueChange={(next) => {
              if (next === 'runs' || next === 'needs-you' || next === 'settings') {
                setView(next)
              }
              setRunId(null)
            }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <TabsList variant="line">
              <TabsTrigger value="runs">{t('cloudBots.page.runs', 'Runs')}</TabsTrigger>
              <TabsTrigger value="needs-you">
                {items.length
                  ? t('cloudBots.page.needsYouCount', 'Needs you ({{count}})', {
                      count: items.length
                    })
                  : t('cloudBots.page.needsYou', 'Needs you')}
              </TabsTrigger>
              <TabsTrigger value="settings">{t('cloudBots.page.settings', 'Settings')}</TabsTrigger>
            </TabsList>
            <div className="-mx-6 min-h-0 flex-1 overflow-y-auto px-6 pt-3 scrollbar-sleek">
              <TabsContent value="runs">
                <div className="space-y-4">
                  {runId ? (
                    <CloudBotRunContainer
                      runId={runId}
                      meUserId={meUserId}
                      needsYou={items}
                      onBack={() => setRunId(null)}
                      onNeedsYouChanged={needsYou.reload}
                    />
                  ) : (
                    <>
                      <CloudBotAskComposer
                        botName={name}
                        disabled={cannotAsk ?? paused}
                        onSend={async (text, { noPr }) => {
                          const result = await cloudBotsCall('startConversation', {
                            botId,
                            body: {
                              ...mutation(),
                              text,
                              ...(noPr ? { publish: 'off' as const } : {})
                            }
                          })
                          if (!result.ok) {
                            toast.error(cloudBotsFailureCopy(result.error, t))
                            return false
                          }
                          setRunId(result.value.runId)
                          runs.reload()
                          return true
                        }}
                      />
                      {runs.state === 'ready' ? (
                        <CloudBotRunsList
                          runs={runs.value.runs}
                          onOpen={(run) => setRunId(run.runId)}
                        />
                      ) : runs.state === 'error' ? (
                        <InlineError
                          title={t('cloudBots.runs.loadFailed', 'Couldn’t load runs.')}
                          detail={cloudBotsFailureCopy(runs.failure, t)}
                          retryLabel={t('cloudBots.retry', 'Retry')}
                          onRetry={runs.reload}
                        />
                      ) : (
                        <div className="space-y-2">
                          <Skeleton className="h-10 w-full" />
                          <Skeleton className="h-10 w-full" />
                        </div>
                      )}
                    </>
                  )}
                </div>
              </TabsContent>
              <TabsContent value="needs-you">
                <CloudBotNeedsYouList
                  items={items}
                  handlers={{
                    ...needs.handlers,
                    openRun: (item) => {
                      setView('runs')
                      setRunId(item.runId ?? null)
                    }
                  }}
                />
              </TabsContent>
              <TabsContent value="settings">
                <CloudBotSettingsContainer
                  bot={bot}
                  meUserId={meUserId}
                  initialCheckId={request.checkId}
                  {...(request.section ? { initialSection: request.section } : {})}
                />
              </TabsContent>
            </div>
          </Tabs>
        ) : (
          <div className="-mx-6 min-h-0 flex-1 space-y-4 overflow-y-auto px-6 scrollbar-sleek">
            {bots.state === 'ready' ? (
              bots.value.bots.length ? (
                <section className="space-y-1">
                  <h4 className="text-xs font-medium text-muted-foreground">
                    {t('cloudBots.page.bots', 'Bots')}
                  </h4>
                  <ul className="-mx-2">
                    {bots.value.bots.map((entry) => (
                      <li key={entry.botId}>
                        <button
                          type="button"
                          className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
                          onClick={() => openCloudBotPage({ botId: entry.botId, view: 'runs' })}
                        >
                          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                          {entry.state !== 'enabled' ? (
                            <span className="text-xs text-muted-foreground">
                              {t('cloudBots.page.paused', 'Paused')}
                            </span>
                          ) : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {t(
                    'cloudBots.page.empty',
                    'No cloud bots yet. Make one with New bot → Orca Cloud.'
                  )}
                </p>
              )
            ) : bots.state === 'error' ? (
              <InlineError
                title={t('cloudBots.page.loadFailed', 'Couldn’t load cloud bots.')}
                detail={cloudBotsFailureCopy(bots.failure, t)}
                retryLabel={t('cloudBots.retry', 'Retry')}
                onRetry={bots.reload}
              />
            ) : (
              <div className="space-y-2">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
              </div>
            )}
            {items.length ? (
              <section className="space-y-1">
                <h4 className="text-xs font-medium text-muted-foreground">
                  {t('cloudBots.page.needsYou', 'Needs you')}
                </h4>
                <CloudBotNeedsYouList
                  items={items}
                  handlers={needs.handlers}
                  botNames={
                    new Map(
                      bots.state === 'ready'
                        ? bots.value.bots.map((entry) => [entry.botId, entry.name])
                        : []
                    )
                  }
                />
              </section>
            ) : null}
            <CloudBotOrgSettings />
          </div>
        )}
        {needs.dialog}
      </DialogContent>
    </Dialog>
  )
}
